import 'reflect-metadata';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
  tenantBySlug,
} from './platform/platform-ops.js';
import { ExportClassificationError } from './platform/tenant-export/export-catalog.js';
import { ExportDecryptError } from './platform/tenant-export/build-export.js';
import { exportTenant } from './platform/tenant-export/run-export.js';
import { ZipLimitError } from './platform/tenant-export/zip-aes.js';
import { acquirePlatformLock, acquireTenantLock, type PlatformLock } from './platform/platform-lock.js';
import { confirmAddendum, generateAddendum } from './platform/tenant-addendum.js';
import {
  CLOSING_SETTLE_MINUTES,
  closeTenant,
  PURGE_DAYS_AFTER_DELIVERY,
  reopenClosing,
  startClosing,
} from './platform/tenant-close.js';
import { checkTenantPurge, purgeTenant } from './platform/tenant-purge.js';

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
  tenant-close         --slug <rede> --start --confirm <rede>: COMEÇA o encerramento da rede (ADR-0034; o
                       identificador repetido em --confirm). Daí em diante a rede não
                       recebe dado novo: as rotinas e as filas param, o WhatsApp que chega fica guardado, as sessões
                       caem e o login fica só para quem baixa e confirma a exportação final (a permissão
                       admin.data.export; as outras telas recusam).
                       A rede suspensa volta a aceitar o login só para isso. A partir de ${CLOSING_SETTLE_MINUTES} minutos depois, a
                       exportação pedida pela rede é a FINAL (tenant-export).
                       --slug <rede> (sem --start): depois da exportação final entregue, confere o arquivo contra o
                       banco e LACRA: a rede fica suspensa e só a reativação (que desfaz o lacre) ou a eliminação a
                       mexem. Se algo mudou, nada é gravado e basta outra exportação final.
                       Saída: 0 lacrada, 3 falta um passo (a mensagem diz qual), 4 mudou, 2 recusa.
                       --slug <rede> --reopen: DESFAZ o lacre e devolve a rede ao encerramento (para lacrar de novo
                       com uma exportação final nova, quando a eliminação recusa por algo que mudou depois do lacre).
  tenant-purge         --slug <rede>: eliminação dos dados (decisão M15-6). Sem --confirm, só CONFERE e mostra o que
                       seria eliminado. Com --confirm <rede> (o identificador repetido), ELIMINA todos os dados da rede,
                       sem volta: só com o encerramento lacrado e ${PURGE_DAYS_AFTER_DELIVERY} dias depois da confirmação do recebimento
                       da exportação final. Sem DDL: só as linhas da rede são apagadas, e as outras redes continuam
                       usando o sistema; o VACUUM depois de cada tabela pesa no disco, então rode fora do horário de
                       atendimento, depois de um pg_dump do banco (as cópias de segurança somem quando vencem). Em
                       etapas: se parar no meio, o mesmo comando continua de onde parou.
  tenant-addendum      --slug <rede> --output <arquivo.zip>: o ADENDO das oposições (SAIR) que chegaram depois da
                       exportação final da rede lacrada, num ZIP cifrado (senha exibida uma vez, como a exportação). A
                       eliminação exige a entrega de toda oposição guardada.
                       --slug <rede> --delivered <código> --sha256 <o que a rede calculou> --received-by "<nome>":
                       confere o arquivo que a rede recebeu e registra a entrega (ficam as iniciais de quem recebeu).

  A exportação, o encerramento (tenant-close) e a eliminação recusam começar durante um deploy que esteja aplicando
  migrações, e o deploy não começa durante eles (deploy-gate). Os comandos do encerramento de uma rede (tenant-close,
  tenant-purge, tenant-reactivate e tenant-addendum) não rodam dois ao mesmo tempo nela.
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
      start: { type: 'boolean', default: false },
      reopen: { type: 'boolean', default: false },
      output: { type: 'string' },
      delivered: { type: 'string' },
      'received-by': { type: 'string' },
      sha256: { type: 'string' },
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
  if (
    command === 'tenant-create' ||
    command === 'tenant-export' ||
    (command === 'tenant-addendum' && values.delivered === undefined)
  ) {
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
  let lock: PlatformLock | null = null;
  let tenantLock: PlatformLock | null = null;
  try {
    // ADR-0034: as operações longas seguram a vez da plataforma (um deploy espera, e elas não começam durante um), e os
    // comandos do encerramento seguram a trava da rede (dois operadores não mexem no encerramento dela ao mesmo tempo).
    if (command === 'tenant-export' || command === 'tenant-close' || command === 'tenant-purge') {
      lock = await acquirePlatformLock(url);
    }
    if (['tenant-close', 'tenant-purge', 'tenant-reactivate', 'tenant-addendum'].includes(command)) {
      const target = await tenantBySlug(owner, values.slug ?? '');
      tenantLock = await acquireTenantLock(url, target.id);
    }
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
        for (const t of rows.filter((r) => r.closingStartedAt || r.closedAt)) {
          out(
            t.purgedAt
              ? `Rede "${t.slug}" encerrada: dados eliminados em ${brasilia(t.purgedAt)}.`
              : t.purgeStartedAt
                ? `Rede "${t.slug}" com a eliminação começada em ${brasilia(t.purgeStartedAt)} e não terminada: ` +
                  `tenant-purge --slug ${t.slug} --confirm ${t.slug} continua.`
                : t.closedAt
                  ? `Rede "${t.slug}" encerrada (lacrada) em ${brasilia(t.closedAt)}: falta a eliminação.`
                  : t.sealingStartedAt
                    ? `Rede "${t.slug}" com o lacre em curso (ou interrompido) desde ${brasilia(t.sealingStartedAt)}: ` +
                      'rode tenant-close de novo (ou tenant-reactivate para cancelar).'
                    : `Rede "${t.slug}" em encerramento desde ${brasilia(t.closingStartedAt!)}: falta a exportação ` +
                      'final e o lacre (tenant-close).',
          );
        }
        for (const t of rows.filter((r) => r.exportRequestId)) {
          out(`Exportação pedida por "${t.slug}": --request ${t.exportRequestId}`);
        }
        // D11 da quinta revisão: o guardado do WhatsApp que não entrou na reativação.
        for (const t of rows.filter((r) => r.heldFailing.optOuts + r.heldFailing.stopped > 0)) {
          out(
            `Guardado do WhatsApp com falha em "${t.slug}": ` +
              [
                t.heldFailing.optOuts > 0
                  ? `${t.heldFailing.optOuts} oposição(ões) sem entrar (nada sai para a rede até entrarem)`
                  : null,
                t.heldFailing.stopped > 0
                  ? `${t.heldFailing.stopped} situação(ões) ou resposta(s) que pararam depois de 5 tentativas`
                  : null,
              ]
                .filter(Boolean)
                .join('; ') +
              '. O código do erro fica em held_message_events (last_error_code).',
          );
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
        if (r.restoredSuspension) {
          out(
            `Encerramento da rede "${values.slug}" cancelado: ela volta SUSPENSA, como estava antes do encerramento.`,
          );
          out('Para ela voltar a operar, rode tenant-reactivate de novo.');
          return 0;
        }
        out(`Rede "${values.slug}" reativada.`);
        if (r.unsealed || r.canceledClosing) {
          out(
            r.unsealed
              ? 'AVISO: o encerramento estava lacrado e o lacre foi desfeito.'
              : 'AVISO: o encerramento foi cancelado.',
          );
          out('Para encerrar de novo: tenant-close --start, exportação final nova, entrega e tenant-close. O prazo da');
          out(
            'eliminação conta da nova confirmação do recebimento. O que o WhatsApp mandou nesse tempo volta à agenda',
          );
          out('antes de qualquer envio.');
          if (r.rolesGranted > 0)
            out(`Códigos de permissão novos concedidos a ${r.rolesGranted} papel(éis) do sistema.`);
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
          ...(r.final ? ['   EXPORTAÇÃO FINAL do encerramento (o lacre confere este arquivo contra o banco)'] : []),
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
        if (values.reopen) {
          const r = await reopenClosing(owner, { slug, operator });
          out(`Lacre de "${slug}" desfeito: a rede voltou ao ENCERRAMENTO (não recebe dado novo; o login fica só para`);
          out(
            'quem baixa e confirma a exportação final). Para lacrar de novo: o administrador pede uma exportação nova,',
          );
          out(`a plataforma gera, ele confirma o recebimento e você roda tenant-close --slug ${slug} (a exportação`);
          out(`anterior, ${r.exportId}, só vale se o banco ainda bater com ela).`);
          return 0;
        }
        if (values.start) {
          // D10 da quinta revisão: o começo derruba as sessões e congela a rede; como a eliminação, pede o identificador.
          if ((values.confirm ?? '').trim() !== slug) {
            console.error(
              `Para começar o encerramento, repita o identificador da rede em --confirm (${slug}). Nada foi gravado.`,
            );
            return 2;
          }
          const r = await startClosing(owner, { slug, operator });
          out(`Rede "${slug}" em ENCERRAMENTO: não recebe mais dado novo. Sessões encerradas: ${r.sessionsRevoked}.`);
          if (r.wasSuspended) out('Ela estava suspensa: o login volta só para baixar e confirmar a exportação final.');
          out(
            r.requestId
              ? `Exportação final, a partir de ${brasilia(r.exportFrom)}: tenant-export --slug ${slug} --request ` +
                  r.requestId
              : `Exportação final: o administrador pede no sistema, e a plataforma gera a partir de ${brasilia(r.exportFrom)}.`,
          );
          out('Depois da confirmação do recebimento, rode tenant-close de novo (sem --start) para lacrar.');
          return 3;
        }
        const r = await closeTenant(owner, { slug, operator });
        if (r.kind === 'wait') {
          out(r.message);
          return 3;
        }
        if (r.kind === 'changed') {
          out(
            `A rede "${slug}" mudou depois do retrato da exportação final: NÃO foi lacrada (continua em encerramento).`,
          );
          if (r.diff.tables.length > 0) out(`Tabelas que mudaram: ${r.diff.tables.join(', ')}.`);
          if (r.diff.actions.length > 0) {
            out(
              `Ações registradas depois do arquivo: ${r.diff.actions.map((x) => `${x.action} (${x.count})`).join(', ')}.`,
            );
          }
          out('Para lacrar: o administrador pede uma exportação nova, a plataforma gera, ele confirma o recebimento e');
          out('você roda tenant-close de novo. A rede continua sem receber dado novo enquanto isso.');
          return 4;
        }
        out(`Rede "${slug}" encerrada e lacrada em ${brasilia(r.closedAt)}: a exportação final bate com o banco.`);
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
          if (c.purgeStartedAt) {
            out(`ELIMINAÇÃO COMEÇADA em ${brasilia(c.purgeStartedAt)} e não terminada: --confirm ${c.slug} continua.`);
          }
          if (c.export) {
            out(
              `Exportação de referência: ${c.export.fileName ?? c.export.id} · gerada em ${brasilia(c.export.readyAt)} · ` +
                `recebimento confirmado em ${brasilia(c.export.deliveredAt)}.`,
            );
            if (c.eligibleAt) out(`Eliminação permitida a partir de: ${brasilia(c.eligibleAt)}.`);
          }
          if (c.activityAfterClose.length > 0) {
            out(
              `Ações registradas depois do lacre: ${c.activityAfterClose.map((x) => `${x.action} (${x.count})`).join(', ')}.`,
            );
          }
          if (c.rowsChanged.length > 0) {
            out(
              `Linhas que mudaram depois do lacre: ${c.rowsChanged
                .map((x) => `${x.table} (${x.sealed} → ${x.now})`)
                .join(', ')}.`,
            );
          }
          const held = Object.entries(c.held);
          if (held.length > 0) {
            out(
              `Guardado do WhatsApp depois da exportação final: ${held.map(([k, n]) => `${k} (${n})`).join(', ')}. ` +
                'Some na eliminação, menos as oposições, que vão no adendo.',
            );
          }
          if (c.optOutsPending > 0) out(`Oposições ainda não entregues à rede: ${c.optOutsPending} (tenant-addendum).`);
          out(`Dados da rede hoje: ${c.rows} linha(s) em ${c.tables.length} tabela(s).`);
          if (c.changedSinceClose) {
            out(
              c.changedSinceClose.tables.length + c.changedSinceClose.actions.length === 0
                ? 'Impressão da exportação lacrada refeita: o banco bate com o arquivo entregue.'
                : `Impressão da exportação lacrada refeita: NÃO bate (${[
                    ...c.changedSinceClose.tables,
                    ...c.changedSinceClose.missing.map((x) => `${x} sumiu`),
                    ...c.changedSinceClose.actions.map((x) => `${x.action} (${x.count})`),
                  ].join(', ')}).`,
            );
          }
          out(`Fila de gatilhos do maior ciclo de chaves estrangeiras: ${c.cycleTriggerEvents} evento(s).`);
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
        // E7 da quinta revisão: antes de cada etapa, as duas travas ainda de pé (a conexão delas não caiu).
        const locks = [lock, tenantLock].filter((l): l is PlatformLock => l !== null);
        const stillHeld = async () => {
          for (const l of locks) await l.assertHeld();
        };
        const r = await purgeTenant(owner, { slug, operator, confirm: values.confirm, stillHeld });
        out(
          `Rede "${slug}" eliminada${r.resumed ? ' (a eliminação continuou de onde tinha parado)' : ''}: ${r.rows} ` +
            `linha(s) em ${r.tables} tabela(s), em ${brasilia(r.purgedAt)}.`,
        );
        out('A linha da rede e a auditoria da plataforma ficam. As cópias de segurança antigas somem quando vencem.');
        return 0;
      }
      case 'tenant-addendum': {
        const slug = values.slug ?? '';
        if (values.delivered !== undefined) {
          const r = await confirmAddendum(owner, {
            slug,
            operator,
            addendumId: values.delivered,
            receivedBy: values['received-by'] ?? '',
            sha256: values.sha256 ?? '',
          });
          out(`Recebimento do adendo registrado: ${r.optOuts} oposição(ões), SHA-256 ${r.sha256}.`);
          return 0;
        }
        const file = values.output;
        if (!file) {
          console.error('Informe o arquivo do adendo (--output <arquivo.zip>, novo, gravado com permissão 0600).');
          return 1;
        }
        // E4 da quinta revisão: o arquivo é gravado antes do registro no banco (sem arquivo, nada é registrado).
        const target = resolve(process.env.INIT_CWD ?? process.cwd(), file);
        const r = await generateAddendum(owner, { slug, operator }, undefined, (bytes) => {
          writeFileSync(target, bytes, { mode: 0o600, flag: 'wx' });
          return Promise.resolve();
        });
        if (sink) await sink.saveLines([`Senha do adendo ${r.addendumId}: ${r.password}`]);
        delivered = true;
        const line = '='.repeat(68);
        out(line);
        out(` ADENDO DAS OPOSIÇÕES de "${slug}": ${r.optOuts} oposição(ões), arquivo ${file} (cifrado, 0600).`);
        out(`   Código:  ${r.addendumId}`);
        out(`   SHA-256: ${r.sha256}`);
        if (output?.kind === 'file') out(` SENHA gravada em: ${output.path} (entregue por outro canal e APAGUE).`);
        else out(`   Senha:   ${r.password}   (exibida UMA vez; entregue por outro canal que não o do arquivo)`);
        out(` Depois da entrega, com o SHA-256 que a rede calcular do arquivo recebido:`);
        out(`   tenant-addendum --slug ${slug} --delivered ${r.addendumId} --sha256 <hash> --received-by "<nome>"`);
        out(line);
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
    await tenantLock?.release();
    await lock?.release();
    await owner.$disconnect();
  }
}

process.exitCode = await main();
