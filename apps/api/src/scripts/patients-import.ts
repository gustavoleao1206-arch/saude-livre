import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { localDateTimeOf } from '@sl/contracts';
import { config } from 'dotenv';
import { AccessService } from '../core/access/access.service.js';
import { AuthCoreModule } from '../core/auth/auth-core.module.js';
import { ClockModule } from '../core/clock/clock.module.js';
import { AppConfigModule } from '../core/config/config.module.js';
import { CryptoModule } from '../core/crypto/crypto.module.js';
import { IdempotencyModule } from '../core/idempotency/idempotency.module.js';
import { PaginationModule } from '../core/pagination/pagination.module.js';
import { createPrismaClient } from '../core/prisma/create-prisma-client.js';
import { PrismaModule } from '../core/prisma/prisma.module.js';
import { TenantContext } from '../core/tenancy/tenant-context.js';
import { TenantDb } from '../core/tenancy/tenant-db.service.js';
import { TenancyModule } from '../core/tenancy/tenancy.module.js';
import { UsageModule } from '../core/usage/usage.module.js';
import { CsvError, readCsvRows } from '../modules/patients/legacy-import/csv.js';
import { importAuth } from '../modules/patients/legacy-import/import-auth.js';
import { type ImportResult, runLegacyImport } from '../modules/patients/legacy-import/importer.js';
import { mapLegacyRow, REQUIRED_COLUMNS } from '../modules/patients/legacy-import/rows.js';
import { PatientStore } from '../modules/patients/patient-store.js';
import { PatientsModule } from '../modules/patients/patients.module.js';
import { PatientsService } from '../modules/patients/patients.service.js';
import { isFrozen, readTenantPhase, tenantPhase } from '../core/tenancy/tenant-active.js';

config({ path: new URL('../../../../.env', import.meta.url), quiet: true });

const HELP = `Uso: pnpm --filter @sl/api patients:import --file <relatorio.csv> --unit-id <id> --actor-email <e-mail>
       --review-file <caminho-novo.csv> [--dry-run] [--tenant-id <id>] [--yes]

Importa o cadastro de pacientes do SuaERPWeb (MIG-01, ADR-0023) pelo serviço de pacientes: CPF cifrado com índice
cego, conferência de CPF em uso e de provável duplicidade, pendências e auditoria ("patient.created", origem
suaerpweb). O código de origem (CLICODIGO) fica em patient_legacy_refs: rodar de novo pula o que já entrou.

  --file          CSV exportado da aba de pacientes (separador ; ou ,; UTF-8 ou Windows-1252)
  --unit-id       unidade de onde veio o relatório (os cadastros ficam registrados nela)
  --actor-email   usuário que responde pela carga (precisa de patients.write na unidade)
  --review-file   arquivo NOVO para a lista de revisão (permissão 0600, fora do iCloud). Tem só a linha, o código
                  de origem, o id no CRM e os motivos; nada de nome, CPF ou telefone
  --dry-run       só confere e conta, sem gravar
  --tenant-id     rede (obrigatório quando o banco tem mais de uma)
  --yes           confirma sem perguntar (obrigatório fora de um terminal)

A saída tem só contagens. Conecta com DATABASE_URL (sl_app, RLS) e usa DATABASE_MIGRATION_URL só para achar a rede.`;

const out = (line = ''): void => {
  process.stdout.write(`${line}\n`);
};

/** O mínimo para o serviço de pacientes, sem as tarefas agendadas da API (agenda, filas, conciliação). */
@Module({
  imports: [
    AppConfigModule,
    ClockModule,
    PrismaModule,
    TenancyModule,
    CryptoModule,
    AuthCoreModule,
    IdempotencyModule,
    PaginationModule,
    UsageModule,
    PatientsModule,
  ],
})
class PatientsImportModule {}

/** A lista de revisão não pode ir para pasta sincronizada pelo iCloud nem sobrescrever outro arquivo. */
function reviewPathProblem(path: string): string | null {
  if (existsSync(path)) return 'o arquivo da lista de revisão já existe (use um caminho novo)';
  const dir = dirname(path);
  if (!existsSync(dir)) return 'a pasta da lista de revisão não existe';
  const real = realpathSync(dir) + sep;
  const home = homedir();
  const synced = [`${home}/Desktop/`, `${home}/Documents/`, `${home}/Library/Mobile Documents/`];
  if (synced.some((p) => real.startsWith(p))) return 'a lista de revisão não pode ficar em pasta do iCloud';
  return null;
}

function printCounts(result: ImportResult, dryRun: boolean): void {
  const c = result.counts;
  const verb = dryRun ? 'seriam criados' : 'criados';
  out(`Linhas lidas: ${String(c.total)}`);
  out(`Cadastros novos (${verb}): ${String(c.created)}`);
  out(`  menores: ${String(c.createdMinors)}; "ainda sem CPF": ${String(c.createdCpfPending)}`);
  out(`Código ligado a cadastro que já existia pelo CPF: ${String(c.linked)}`);
  out(`Já importados antes (pulados): ${String(c.alreadyImported)}`);
  out(`CPF de outra pessoa na rede (não entram): ${String(c.cpfConflicts)}`);
  const excluded = Object.values(c.excluded).reduce((a, b) => a + b, 0);
  out(`Fora da carga: ${String(excluded)}`);
  for (const [k, n] of Object.entries(c.excluded)) if (n > 0) out(`  ${k}: ${String(n)}`);
  out('Lista de revisão (os cadastros entram, menos os de fora da carga):');
  for (const [k, n] of Object.entries(c.review)) if (n > 0) out(`  ${k}: ${String(n)}`);
  out('Campos descartados por estarem inválidos:');
  for (const [k, n] of Object.entries(c.warnings)) if (n > 0) out(`  ${k}: ${String(n)}`);
  const errors = Object.entries(c.errors);
  out(`Recusas da API: ${String(errors.reduce((a, [, n]) => a + n, 0))}`);
  for (const [k, n] of errors) out(`  ${k}: ${String(n)}`);
}

async function main(): Promise<number> {
  const values = parseArgs({
    options: {
      file: { type: 'string' },
      'unit-id': { type: 'string' },
      'actor-email': { type: 'string' },
      'review-file': { type: 'string' },
      'tenant-id': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      yes: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  }).values;
  if (values.help) {
    out(HELP);
    return 0;
  }
  const file = values.file;
  const unitId = values['unit-id'];
  const actorEmail = values['actor-email']?.trim().toLowerCase();
  const reviewFile = values['review-file'] ? resolve(values['review-file']) : undefined;
  if (!file || !unitId || !actorEmail || !reviewFile) {
    console.error('Informe --file, --unit-id, --actor-email e --review-file (veja --help).');
    return 1;
  }
  const dryRun = values['dry-run'];
  const reviewProblem = reviewPathProblem(reviewFile);
  if (reviewProblem) {
    console.error(`Lista de revisão: ${reviewProblem}.`);
    return 1;
  }
  const ownerUrl = process.env.DATABASE_MIGRATION_URL;
  if (!ownerUrl || !process.env.DATABASE_URL) {
    console.error('DATABASE_URL e DATABASE_MIGRATION_URL precisam estar no ambiente (.env da raiz).');
    return 1;
  }

  let csv;
  try {
    csv = readCsvRows(new Uint8Array(readFileSync(file)));
  } catch (error) {
    console.error(error instanceof CsvError ? `CSV: ${error.message}.` : 'Não foi possível ler o arquivo.');
    return 1;
  }
  const missing = REQUIRED_COLUMNS.filter((c) => !csv.columns.includes(c));
  if (missing.length > 0) {
    console.error(`Colunas obrigatórias ausentes no cabeçalho: ${missing.join(', ')}.`);
    return 1;
  }

  // A rede pela conexão de migração (a tabela de redes não tem RLS); o resto, como sl_app, com RLS.
  const owner = createPrismaClient(ownerUrl);
  let tenantId: string;
  try {
    const tenants = await owner.tenant.findMany({
      select: {
        id: true,
        status: true,
        closingStartedAt: true,
        sealingStartedAt: true,
        closedAt: true,
        purgeStartedAt: true,
        purgedAt: true,
      },
    });
    const tenant = values['tenant-id'] ? tenants.find((t) => t.id === values['tenant-id']) : tenants[0];
    if (!tenant || (!values['tenant-id'] && tenants.length !== 1)) {
      console.error('Informe a rede com --tenant-id (o banco tem mais de uma, nenhuma, ou o id não existe).');
      return 1;
    }
    // ADR-0034: a rede em encerramento, lacrada ou eliminada não recebe dado novo.
    if (isFrozen(tenantPhase(tenant))) {
      console.error('A rede está em encerramento ou encerrada (ADR-0034): nada foi gravado.');
      return 1;
    }
    tenantId = tenant.id;
  } finally {
    await owner.$disconnect();
  }

  const app = await NestFactory.createApplicationContext(PatientsImportModule, {
    logger: false,
    abortOnError: false,
  });
  try {
    const db = app.get(TenantDb);
    const runId = randomUUID();
    const now = new Date();
    const actor = await importAuth(db, app.get(AccessService), { tenantId, actorEmail, unitId, runId, now });
    if ('error' in actor) {
      console.error(actor.error);
      return 1;
    }
    const { auth, unit } = actor;
    const today = localDateTimeOf(now, unit.timezone).date;
    const rows = csv.rows.map((r) => mapLegacyRow(r.line, r.values, today));

    if (!dryRun && !values.yes) {
      if (!process.stdin.isTTY) {
        console.error('Fora de um terminal, confirme com --yes.');
        return 1;
      }
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await rl.question(`Importar ${String(rows.length)} linhas na unidade "${unit.name}"? (s/N) `);
      rl.close();
      if (!/^s(im)?$/i.test(answer.trim())) {
        out('Nada foi gravado.');
        return 0;
      }
    }

    const result = await runLegacyImport(
      { service: app.get(PatientsService), store: app.get(PatientStore), db, context: app.get(TenantContext) },
      {
        auth,
        client: { ip: null, userAgent: 'patients:import (SuaERPWeb)', requestId: runId },
        unitId,
        rows,
        dryRun,
        // ADR-0034: antes de cada linha, a rede ainda aceita dado novo (a confirmação no terminal pode ter demorado, e
        // a rede pode entrar em encerramento no meio da carga). O que já entrou fica, e a carga para.
        shouldStop: async () => isFrozen(await db.run((tx) => readTenantPhase(tx, tenantId))),
      },
    );
    const lines = ['linha;codigo_origem;id_crm;motivos'];
    for (const r of result.review) {
      lines.push([String(r.line), r.code ?? '', r.patientId ?? '', r.reasons.join(',')].join(';'));
    }
    writeFileSync(reviewFile, `${lines.join('\n')}\n`, { mode: 0o600, flag: 'wx' });

    out(dryRun ? 'SIMULAÇÃO (--dry-run): nada foi gravado.' : `Carga concluída. Execução ${runId} (auditoria).`);
    printCounts(result, dryRun);
    out(`Lista de revisão: ${String(result.review.length)} linhas em ${reviewFile} (permissão 0600).`);
    return 0;
  } finally {
    await app.close();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    // Só o tipo do erro: a mensagem de um erro do banco pode trazer valores das linhas. A da configuração do ambiente
    // cita só os nomes das variáveis.
    if (error instanceof Error && error.message.startsWith('Configuração de ambiente inválida')) {
      console.error(error.message);
      process.exitCode = 1;
      return;
    }
    const name = error instanceof Error ? error.name : 'Erro';
    const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : '';
    console.error(`Falha na importação (${name}${code ? ` ${code}` : ''}). Nada além do que já foi gravado mudou.`);
    process.exitCode = 1;
  },
);
