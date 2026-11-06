import { createInterface, type Interface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { formatCnpj } from '@sl/contracts';
import { config } from 'dotenv';
import { createPrismaClient, databaseNameOf } from '../core/prisma/create-prisma-client.js';
import {
  type BootstrapField,
  BootstrapInputError,
  type BootstrapPlan,
  type BootstrapRawInput,
  buildBootstrapPlan,
  buildDemoPlan,
  DEFAULT_ADMIN_NAME,
  DEFAULT_TIMEZONE_BY_UF,
  OPTIONAL_FIELDS,
  validateBootstrapField,
} from './bootstrap/bootstrap-plan.js';
import { type BootstrapResult, BootstrapRefusedError, runBootstrap } from './bootstrap/run-bootstrap.js';

// Primeiro acesso: cria a rede, o primeiro CNPJ/unidade e o administrador da rede com senha
// provisória exibida uma única vez. Uso: pnpm --filter @sl/api admin:bootstrap [--demo] [--help]
config({ path: new URL('../../../../.env', import.meta.url), quiet: true });

const FIELDS: { field: BootstrapField; flag: string; label: string }[] = [
  { field: 'tenantName', flag: 'tenant-name', label: 'Nome da rede' },
  { field: 'cnpj', flag: 'cnpj', label: 'CNPJ (numérico ou alfanumérico)' },
  { field: 'corporateName', flag: 'corporate-name', label: 'Razão social' },
  { field: 'tradeName', flag: 'trade-name', label: 'Nome fantasia (opcional)' },
  { field: 'unitName', flag: 'unit-name', label: 'Primeira unidade — nome' },
  { field: 'unitCode', flag: 'unit-code', label: 'Primeira unidade — código (ex.: MCZ-01)' },
  { field: 'unitCity', flag: 'unit-city', label: 'Primeira unidade — cidade' },
  { field: 'unitUf', flag: 'unit-uf', label: 'Primeira unidade — UF' },
  { field: 'unitTimezone', flag: 'unit-timezone', label: 'Primeira unidade — fuso horário' },
  { field: 'unitCnes', flag: 'unit-cnes', label: 'Primeira unidade — CNES (opcional)' },
  { field: 'adminName', flag: 'admin-name', label: 'Nome do administrador' },
  { field: 'adminEmail', flag: 'admin-email', label: 'E-mail do administrador' },
];

const envName = (flag: string) => `SL_BOOTSTRAP_${flag.toUpperCase().replace(/-/g, '_')}`;

const HELP = `Uso: pnpm --filter @sl/api admin:bootstrap [opções]

Cria a rede inicial (tenant), o primeiro CNPJ e a primeira unidade, os 7 papéis do sistema e o
administrador da rede, com SENHA PROVISÓRIA exibida uma única vez (válida por 72 h, troca
obrigatória e cadastro de MFA no primeiro acesso). Recusa rodar se já existir uma rede.
Conecta com DATABASE_MIGRATION_URL (papel de migração).

Sem opções e num terminal interativo, pergunta cada dado. Fora de um terminal (ou com
--non-interactive), todos os dados obrigatórios precisam vir por opção ou variável de ambiente.

Opções:
  --demo               cria uma rede de DEMONSTRAÇÃO com dados fictícios (2 CNPJs, 4 unidades
                       no Nordeste); só em banco vazio
  --non-interactive    não pergunta nada; falha se faltar dado
  --help               mostra esta ajuda
${FIELDS.map((f) => `  --${f.flag.padEnd(19)}${f.label}  [${envName(f.flag)}]`).join('\n')}
`;

const out = (text = '') => process.stdout.write(`${text}\n`);

async function promptMissing(rl: Interface, raw: BootstrapRawInput): Promise<BootstrapRawInput> {
  const answers: BootstrapRawInput = { ...raw };
  for (const { field, label } of FIELDS) {
    let fallback: string | undefined;
    if (field === 'adminName') fallback = DEFAULT_ADMIN_NAME;
    if (field === 'unitTimezone' && answers.unitUf) {
      fallback = DEFAULT_TIMEZONE_BY_UF[answers.unitUf.trim().toUpperCase() as keyof typeof DEFAULT_TIMEZONE_BY_UF];
    }
    // Valor já informado por opção/ambiente e válido: não pergunta.
    if (answers[field] !== undefined && validateBootstrapField(field, answers[field]).ok) continue;
    for (;;) {
      const suffix = fallback ? ` [${fallback}]` : '';
      const typed = (await rl.question(`${label}${suffix}: `)).trim();
      const value = typed === '' ? fallback : typed;
      if (value === undefined && OPTIONAL_FIELDS.has(field)) {
        answers[field] = undefined;
        break;
      }
      const check = validateBootstrapField(field, value);
      if (check.ok && value !== undefined) {
        answers[field] = value;
        break;
      }
      out(`  ${check.ok ? 'Campo obrigatório' : check.message}`);
    }
  }
  return answers;
}

function describePlan(plan: BootstrapPlan): void {
  out(
    `\nRede: ${plan.tenant.name} (${plan.tenant.slug})${plan.mode === 'demo' ? ' — DEMONSTRAÇÃO, dados fictícios' : ''}`,
  );
  plan.legalEntities.forEach((l) => out(`CNPJ: ${formatCnpj(l.cnpj)} — ${l.corporateName}`));
  plan.units.forEach((u) => out(`Unidade: ${u.code} — ${u.name} (${u.city}/${u.uf}, ${u.timezone})`));
  out(`Administrador da rede: ${plan.admin.name} <${plan.admin.email}>`);
}

function printResult(result: BootstrapResult, timezone: string): void {
  const expires = result.credentials.expiresAt.toLocaleString('pt-BR', { timeZone: timezone });
  const line = '='.repeat(68);
  out(
    `\nRede criada: ${result.tenant.name} · ${result.units.length} unidade(s) · ${result.rolesCreated.length} papéis.`,
  );
  out(line);
  out(' SENHA PROVISÓRIA — exibida UMA única vez. Anote e entregue pessoalmente.');
  out(`   E-mail:      ${result.admin.email}`);
  out(`   Senha:       ${result.credentials.temporaryPassword}`);
  out(`   Válida até:  ${expires} (${timezone})`);
  out(' No primeiro acesso: troca obrigatória da senha e cadastro do MFA (app autenticador).');
  out(line);
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      demo: { type: 'boolean', default: false },
      'non-interactive': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
      ...Object.fromEntries(FIELDS.map((f) => [f.flag, { type: 'string' as const }])),
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.help) {
    out(HELP);
    return 0;
  }

  const url = process.env.DATABASE_MIGRATION_URL;
  if (!url) {
    console.error('DATABASE_MIGRATION_URL ausente (papel de migração). Configure o .env da raiz.');
    return 1;
  }

  const raw: BootstrapRawInput = {};
  for (const { field, flag } of FIELDS) {
    const value = (values as Record<string, unknown>)[flag] ?? process.env[envName(flag)];
    if (typeof value === 'string') raw[field] = value;
  }
  const interactive = !values['non-interactive'] && Boolean(process.stdin.isTTY && process.stdout.isTTY);

  out(`Saúde Livre CRM — primeiro acesso (banco: ${databaseNameOf(url)})`);
  let plan: BootstrapPlan;
  const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    if (values.demo) {
      plan = buildDemoPlan({ name: raw.adminName, email: raw.adminEmail });
    } else {
      plan = buildBootstrapPlan(rl ? await promptMissing(rl, raw) : raw);
    }
    describePlan(plan);
    if (rl) {
      const confirm = (await rl.question('\nCriar a rede com estes dados? [s/N] ')).trim().toLowerCase();
      if (confirm !== 's' && confirm !== 'sim') {
        out('Cancelado. Nada foi gravado.');
        return 1;
      }
    }
  } catch (error) {
    if (error instanceof BootstrapInputError) {
      console.error('\nDados inválidos ou ausentes:');
      for (const issue of error.issues) {
        const flag = FIELDS.find((f) => f.field === issue.field)?.flag ?? issue.field;
        console.error(`  --${flag} (${envName(flag)}): ${issue.message}`);
      }
      return 1;
    }
    throw error;
  } finally {
    rl?.close();
  }

  const owner = createPrismaClient(url, { max: 2 });
  try {
    const result = await runBootstrap(owner, plan);
    printResult(result, plan.units[0]?.timezone ?? 'America/Sao_Paulo');
    return 0;
  } catch (error) {
    if (error instanceof BootstrapRefusedError) {
      console.error(`\n${error.message}`);
      return 2;
    }
    // Mensagem do banco sem pilha (pode citar o e-mail em caso de duplicidade; nunca a senha).
    console.error('\nFalha no bootstrap:', error instanceof Error ? error.message : error);
    return 1;
  } finally {
    await owner.$disconnect();
  }
}

process.exitCode = await main();
