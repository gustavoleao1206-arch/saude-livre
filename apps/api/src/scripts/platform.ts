import { parseArgs } from 'node:util';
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
  suspendTenant,
} from './platform/platform-ops.js';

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
`;

const out = (text = '') => process.stdout.write(`${text}\n`);

function parse() {
  return parseArgs({
    options: {
      operator: { type: 'string' },
      slug: { type: 'string' },
      reason: { type: 'string' },
      external: { type: 'boolean', default: false },
      'saas-contract': { type: 'string' },
      'lgpd-docs': { type: 'string' },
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
  if (command === 'tenant-create') {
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
        out(`${rows.length} rede(s).`);
        return 0;
      }
      case 'tenant-suspend': {
        const r = await suspendTenant(owner, { slug: values.slug ?? '', reason: values.reason ?? '', operator });
        out(`Rede "${values.slug}" suspensa. Sessões encerradas: ${r.sessionsRevoked}.`);
        return 0;
      }
      case 'tenant-reactivate': {
        await reactivateTenant(owner, { slug: values.slug ?? '', operator });
        out(`Rede "${values.slug}" reativada.`);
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
      default:
        console.error(`Comando desconhecido: ${command}. Veja --help.`);
        return 1;
    }
  } catch (error) {
    if (error instanceof PlatformRefusedError) {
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
