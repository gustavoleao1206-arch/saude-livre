import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { TENANT_EXPORT_DOWNLOAD_HOURS } from '@sl/contracts';
import { config } from 'dotenv';
import { createPrismaClient, databaseNameOf } from '../core/prisma/create-prisma-client.js';
import { BootstrapInputError, type BootstrapRawInput, buildBootstrapPlan } from './bootstrap/bootstrap-plan.js';
import { seedConsentTermDrafts } from './bootstrap/seed-patients.js';
import {
  chooseCredentialsOutput,
  type CredentialsFile,
  type CredentialsOutput,
  CredentialsOutputError,
  CREDENTIALS_OPTIONS_HELP,
  credentialsLines,
  openCredentialsSink,
} from './cli/credentials-output.js';
import {
  createTenant,
  listTenants,
  PlatformRefusedError,
  reactivateTenant,
  setTenantDomain,
  setTenantLimits,
  suspendTenant,
} from './platform/platform-ops.js';
import { ExportClassificationError } from './platform/tenant-export/export-catalog.js';
import { ExportDecryptError } from './platform/tenant-export/build-export.js';
import { exportTenant } from './platform/tenant-export/run-export.js';
import { ZipLimitError } from './platform/tenant-export/zip-aes.js';
import {
  checkTenantPurge,
  CLOSE_MIN_SUSPENDED_MINUTES,
  closeTenant,
  PURGE_DAYS_AFTER_DELIVERY,
  purgeTenant,
} from './platform/tenant-purge.js';

// M15a e M15c: comandos da plataforma, só no servidor, com o papel de migração (DATABASE_MIGRATION_URL).
// Uso: pnpm --filter @sl/api platform <comando> [opções]. Cada comando fica registrado em platform_events.
config({ path: new URL('../../../../.env', import.meta.url), quiet: true });

const CREATE_FIELDS: { field: keyof BootstrapRawInput; flag: string }[] = [
  { field: 'tenantName', flag: 'tenant-name' },
  { field: 'cnpj', flag: 'cnpj' },
  { field: 'corporateName', flag: 'corporate-name' },
  { field: 'tradeName', flag: 'trade-name' },
  { field: 'unitName', flag: 'unit-name' },
  { field: 'unitCode', flag: 'unit-code' },
  { field: 'unitCity', flag: 'unit-city' },
  { field: 'unitUf', flag: 'unit-uf' },
  { field: 'unitTimezone', flag: 'unit-timezone' },
  { field: 'unitCnes', flag: 'unit-cnes' },
  { field: 'adminName', flag: 'admin-name' },
  { field: 'adminEmail', flag: 'admin-email' },
];

const HELP = `Uso: pnpm --filter @sl/api platform <comando> --operator "<quem opera>" [opções]

Comandos (conectam com DATABASE_MIGRATION_URL e ficam registrados na auditoria da plataforma):
  tenants              lista as redes com a situação e o uso em números (sem dado de negócio)
  tenant-create        cria uma rede ao lado das que já existem (CNPJ, unidade, papéis e administrador,
                       com SENHA PROVISÓRIA exibida uma única vez); sem perguntas: todos os dados por opção
                       --${CREATE_FIELDS.map((f) => f.flag).join(', --')}
                       --external --saas-contract <ref> --lgpd-docs <ref>
                                       rede de fora do grupo: só com as referências do contrato SaaS
                                       e dos documentos da LGPD (decisão M15-1)
${CREDENTIALS_OPTIONS_HELP}
  tenant-suspend       --slug <rede> --reason "<motivo>": recusa o login e encerra as sessões abertas
  tenant-reactivate    --slug <rede>
  tenant-domain        --slug <rede> --add <endereço> | --remove <endereço>: o domínio da rede, apontado para este
                       servidor, mostra a marca dela na tela de login (sem porta, sem IP)
  tenant-limits        --slug <rede> [--units <n|none>] [--users <n|none>]: limites operacionais da rede (unidades e
                       usuários ativos; none tira o limite). Abaixo do uso de hoje é aceito: não tira o acesso de
                       ninguém, só barra criar e reativar
  tenant-export        --slug <rede> --request <código>: gera a exportação completa PEDIDA pelo administrador da
                       rede no sistema (o código aparece em "tenants"); o ZIP cifrado (AES-256) fica para ele baixar
                       no sistema por ${TENANT_EXPORT_DOWNLOAD_HOURS} horas, e a SENHA é exibida uma única vez, para entregar por OUTRO canal
                       (telefone ou pessoalmente). Precisa da DATA_ENCRYPTION_KEY do servidor (abre CPF, CNS etc.).
                       Aceita --credentials-file e --print-password, como a criação.
  tenant-close         --slug <rede>: encerramento da rede (ADR-0034), depois da exportação completa entregue. Suspende a
                       rede (se ainda estiver ativa) e, com ela suspensa há ${CLOSE_MIN_SUSPENDED_MINUTES} minutos, confere a exportação entregue
                       contra o banco e LACRA o encerramento: dali em diante a rede não grava mais nada. Se algo mudou
                       depois do arquivo, não lacra (a rede precisa de uma exportação nova). A reativação desfaz o lacre.
  tenant-purge         --slug <rede>: eliminação dos dados (decisão M15-6). Sem --confirm, só CONFERE e mostra o que
                       seria eliminado. Com --confirm <rede> (o identificador repetido), ELIMINA todos os dados da rede,
                       sem volta: só com o encerramento lacrado e ${PURGE_DAYS_AFTER_DELIVERY} dias depois da confirmação do recebimento
                       da exportação. Rode fora do horário de atendimento: as tabelas ficam travadas enquanto o comando
                       trabalha. Faça antes um pg_dump do banco (as cópias de segurança somem quando vencem).
`;

const out = (text = '') => process.stdout.write(`${text}\n`);
const brasilia = (at: Date) => `${at.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })} (Brasília)`;

function parse() {
  return parseArgs({
    options: {
      operator: { type: 'string' },
      slug: { type: 'string' },
      reason: { type: 'string' },
      external: { type: 'boolean', default: false },
      'saas-contract': { type: 'string' },
      'lgpd-docs': { type: 'string' },
      request: { type: 'string' },
      add: { type: 'string' },
      units: { type: 'string' },
      users: { type: 'string' },
      remove: { type: 'string' },
      confirm: { type: 'string' },
      'credentials-file': { type: 'string' },
      'print-password': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
      ...Object.fromEntries(CREATE_FIELDS.map((f) => [f.flag, { type: 'string' as const }])),
    },
    strict: true,
    allowPositionals: true,
  });
}

async function main(): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error, '\nVeja --help.');
    return 1;
  }
  const { values, positionals } = parsed;
  const command = positionals[0];
  if (values.help || !command) {
    out(HELP);
    return values.help ? 0 : 1;
  }
  const url = process.env.DATABASE_MIGRATION_URL;
  if (!url) {
    console.error('DATABASE_MIGRATION_URL ausente (papel de migração). Configure o .env da raiz.');
    return 1;
  }
  const operator = values.operator ?? '';
  out(`Saúde Livre CRM — plataforma (banco: ${databaseNameOf(url)})`);

  // A senha provisória só existe na criação: o destino é decidido antes de gravar qualquer coisa.
  let output: CredentialsOutput | null = null;
  let sink: CredentialsFile | null = null;
  if (command === 'tenant-create' || command === 'tenant-export') {
    try {
      output = chooseCredentialsOutput({
        stdoutIsTTY: Boolean(process.stdout.isTTY),
        credentialsFile: values['credentials-file'],
        printPassword: values['print-password'],
        baseDir: process.env.INIT_CWD,
      });
      sink = await openCredentialsSink(output);
    } catch (error) {
      if (error instanceof CredentialsOutputError) {
        console.error(error.message);
        return 1;
      }
      throw error;
    }
  }

  const owner = createPrismaClient(url, { max: 2 });
  let delivered = false;
  try {
    switch (command) {
      case 'tenants': {
        const rows = await listTenants(owner, operator);
        for (const t of rows) {
          out(
            `${t.slug.padEnd(24)} ${t.status === 'active' ? 'ativa   ' : 'suspensa'} ${t.external ? 'externa ' : 'do grupo'} ` +
              `unidades ${t.units} · usuários ativos ${t.activeUsers} · pessoas ${t.people} · ${t.name}`,
          );
        }
        for (const t of rows.filter((r) => r.domains.length > 0))
          out(`Endereços de "${t.slug}": ${t.domains.join(', ')}`);
        for (const t of rows.filter((r) => r.maxUnits !== null || r.maxActiveUsers !== null)) {
          out(
            `Limites de "${t.slug}": unidades ${t.maxUnits ?? 'sem limite'} · usuários ativos ${t.maxActiveUsers ?? 'sem limite'}`,
          );
        }
        for (const t of rows.filter((r) => r.closedAt)) {
          out(
            t.purgedAt
              ? `Rede "${t.slug}" encerrada: dados eliminados em ${brasilia(t.purgedAt)}.`
              : `Rede "${t.slug}" encerrada (lacrada) em ${brasilia(t.closedAt!)}: falta a eliminação.`,
          );
        }
        for (const t of rows.filter((r) => r.exportRequestId)) {
          out(`Exportação pedida por "${t.slug}": --request ${t.exportRequestId}`);
        }
        out(`${rows.length} rede(s).`);
        return 0;
      }
      case 'tenant-suspend': {
        const r = await suspendTenant(owner, { slug: values.slug ?? '', reason: values.reason ?? '', operator });
        out(`Rede "${values.slug}" suspensa. Sessões encerradas: ${r.sessionsRevoked}.`);
        return 0;
      }
      case 'tenant-reactivate': {
        const r = await reactivateTenant(owner, { slug: values.slug ?? '', operator });
        out(`Rede "${values.slug}" reativada.`);
        if (r.unsealed) {
          out('AVISO: o encerramento estava lacrado e o lacre foi desfeito. Para encerrar de novo: exportação nova,');
          out('entrega e tenant-close. O prazo da eliminação conta da nova confirmação do recebimento.');
        }
        return 0;
      }
      case 'tenant-create': {
        const raw: BootstrapRawInput = {};
        for (const { field, flag } of CREATE_FIELDS) {
          const value = (values as Record<string, unknown>)[flag];
          if (typeof value === 'string') raw[field] = value;
        }
        const plan = buildBootstrapPlan(raw);
        if (output?.kind === 'stdout') console.error(output.warning);
        const result = await createTenant(owner, plan, {
          operator,
          external: values.external,
          saasContractRef: values['saas-contract'] ?? null,
          lgpdDocsRef: values['lgpd-docs'] ?? null,
        });
        try {
          await seedConsentTermDrafts(owner, {
            tenantId: result.tenant.id,
            adminId: result.admin.id,
            unitIds: result.units.map((u) => u.id),
            now: new Date(),
          });
          out(
            'Termos de consentimento criados como RASCUNHO: publique-os em Configurações depois da revisão jurídica.',
          );
        } catch (error) {
          console.error(
            'Rede criada, mas os termos não foram gravados:',
            error instanceof Error ? error.message : error,
          );
        }
        const timezone = plan.units[0]?.timezone ?? 'America/Sao_Paulo';
        const credentials = { email: result.admin.email, ...result.credentials };
        if (sink) await sink.save(credentials, timezone);
        delivered = true;
        out(`\nRede criada: ${result.tenant.name} (${result.tenant.slug}) · ${result.units.length} unidade(s).`);
        if (output) credentialsLines(output, credentials, timezone).forEach((line) => out(line));
        return 0;
      }
      case 'tenant-domain': {
        if (!values.add === !values.remove) {
          console.error('Use --add <endereço> OU --remove <endereço>.');
          return 1;
        }
        const r = await setTenantDomain(owner, {
          slug: values.slug ?? '',
          hostname: values.add ?? values.remove ?? '',
          operator,
          remove: !!values.remove,
        });
        out(`Endereço ${r.hostname} ${values.remove ? 'removido da' : 'acrescentado à'} rede "${values.slug}".`);
        return 0;
      }
      case 'tenant-limits': {
        const limit = (raw: string | undefined): number | null | undefined => {
          if (raw === undefined) return undefined;
          if (raw.trim().toLowerCase() === 'none') return null;
          return /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
        };
        const r = await setTenantLimits(owner, {
          slug: values.slug ?? '',
          operator,
          units: limit(values.units),
          users: limit(values.users),
        });
        out(
          `Limites de "${values.slug}": unidades ${r.maxUnits ?? 'sem limite'} (ativas ${r.activeUnits}) · ` +
            `usuários ativos ${r.maxActiveUsers ?? 'sem limite'} (ativos ${r.activeUsers}).`,
        );
        if (r.overUnits || r.overUsers) {
          out('AVISO: o uso de hoje passa do limite. Ninguém perde o acesso; criar e reativar ficam bloqueados.');
        }
        return 0;
      }
      case 'tenant-export': {
        const key = process.env.DATA_ENCRYPTION_KEY;
        if (!key) {
          console.error('DATA_ENCRYPTION_KEY ausente: a exportação abre os dados cifrados com a chave do servidor.');
          return 1;
        }
        if (output?.kind === 'stdout') console.error(output.warning);
        const r = await exportTenant(
          owner,
          { slug: values.slug ?? '', requestId: values.request ?? '', operator },
          { DATA_ENCRYPTION_KEY: key },
        );
        const until = `${r.expiresAt.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })} (Brasília)`;
        const info = [
          `   Arquivo:     ${r.fileName} · ${(r.bytes / 1_048_576).toFixed(1)} MB · ${r.tables} tabelas · ${r.rows} linhas`,
          `   SHA-256:     ${r.sha256}`,
          `   Baixar até:  ${until} (no sistema, em Administração > Exportação da rede)`,
        ];
        if (sink) await sink.saveLines([`Senha da exportação: ${r.password}`, ...info.map((l) => l.trim())]);
        delivered = true;
        const line = '='.repeat(68);
        out(line);
        if (output?.kind === 'file') {
          out(` SENHA DA EXPORTAÇÃO gravada em: ${output.path}`);
          out('   (arquivo novo, permissão 0600). Entregue por telefone ou pessoalmente e APAGUE o arquivo.');
        } else {
          out(' SENHA DA EXPORTAÇÃO — exibida UMA única vez. Dite por telefone ou entregue pessoalmente ao');
          out(' administrador da rede; nunca pelo mesmo canal do arquivo (ele baixa o arquivo no sistema).');
          out(`   Senha:       ${r.password}`);
        }
        info.forEach((l) => out(l));
        out(line);
        return 0;
      }
      case 'tenant-close': {
        const slug = values.slug ?? '';
        const r = await closeTenant(owner, { slug, operator });
        if (r.kind === 'wait') {
          if (r.suspendedNow) out(`Rede "${slug}" suspensa agora: o login é recusado e as sessões abertas caíram.`);
          out(
            `O lacre precisa da rede suspensa há ${CLOSE_MIN_SUSPENDED_MINUTES} minutos (as gravações em curso terminam antes). ` +
              `Rode tenant-close de novo a partir de ${brasilia(r.retryAt)}.`,
          );
          return 2;
        }
        if (r.kind === 'changed') {
          out(`A rede "${slug}" mudou depois do retrato do arquivo entregue: NÃO foi lacrada (ela continua suspensa).`);
          if (r.diff.tables.length > 0) out(`Tabelas que mudaram: ${r.diff.tables.join(', ')}.`);
          if (r.diff.actions.length > 0) {
            out(
              `Ações registradas depois do arquivo: ${r.diff.actions.map((x) => `${x.action} (${x.count})`).join(', ')}.`,
            );
          }
          out(
            'Para encerrar: reative a rede, o administrador pede uma exportação nova, a plataforma gera, ele confirma',
          );
          out('o recebimento e você roda tenant-close de novo.');
          return 2;
        }
        out(`Rede "${slug}" encerrada e lacrada em ${brasilia(r.closedAt)}: a exportação entregue bate com o banco.`);
        out(`A eliminação (tenant-purge) fica permitida a partir de ${brasilia(r.eligibleAt)}.`);
        return 0;
      }
      case 'tenant-purge': {
        const slug = values.slug ?? '';
        if (values.confirm === undefined) {
          const c = await checkTenantPurge(owner, { slug, operator });
          out(
            `Rede "${c.slug}" (${c.name}): ${c.suspendedAt ? `suspensa desde ${brasilia(c.suspendedAt)}` : 'ATIVA'}.`,
          );
          out(
            c.closedAt
              ? `Encerramento lacrado em ${brasilia(c.closedAt)}.`
              : 'Encerramento NÃO lacrado (tenant-close).',
          );
          if (c.export) {
            out(
              `Exportação de referência: ${c.export.fileName ?? c.export.id} · gerada em ${brasilia(c.export.readyAt)} · ` +
                `recebimento confirmado em ${brasilia(c.export.deliveredAt)}.`,
            );
            out(`Eliminação permitida a partir de: ${brasilia(c.eligibleAt!)}.`);
          }
          if (c.activityAfterClose.length > 0) {
            out(
              `Ações de pessoas da rede depois do lacre: ${c.activityAfterClose
                .map((x) => `${x.action} (${x.count})`)
                .join(', ')}.`,
            );
          }
          out(`Dados da rede hoje: ${c.rows} linha(s) em ${c.tables.length} tabela(s).`);
          if (c.blockers.length > 0) {
            out('NÃO PODE SER ELIMINADA:');
            c.blockers.forEach((b) => out(`- ${b.message}`));
            return 2;
          }
          out(
            `Pode ser eliminada. Para eliminar, sem volta, repita o comando com --confirm ${c.slug}, fora do horário ` +
              'de atendimento e depois de um pg_dump do banco.',
          );
          return 0;
        }
        const r = await purgeTenant(owner, { slug, operator, confirm: values.confirm });
        out(`Rede "${slug}" eliminada: ${r.rows} linha(s) em ${r.tables} tabela(s), em ${brasilia(r.purgedAt)}.`);
        out('A linha da rede e a auditoria da plataforma ficam. As cópias de segurança antigas somem quando vencem.');
        return 0;
      }
      default:
        console.error(`Comando desconhecido: ${command}. Veja --help.`);
        return 1;
    }
  } catch (error) {
    if (
      error instanceof PlatformRefusedError ||
      error instanceof ExportClassificationError ||
      error instanceof ExportDecryptError ||
      error instanceof ZipLimitError
    ) {
      console.error(error.message);
      return 2;
    }
    if (error instanceof BootstrapInputError) {
      console.error('Dados inválidos ou ausentes:');
      for (const issue of error.issues) {
        const flag = CREATE_FIELDS.find((f) => f.field === issue.field)?.flag ?? issue.field;
        console.error(`  --${flag}: ${issue.message}`);
      }
      return 1;
    }
    console.error('Falha no comando:', error instanceof Error ? error.message : error);
    return 1;
  } finally {
    if (!delivered) await sink?.discard();
    await owner.$disconnect();
  }
}

process.exitCode = await main();
