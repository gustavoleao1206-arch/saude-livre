import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { config } from 'dotenv';
import { createPrismaClient, databaseNameOf } from '../core/prisma/create-prisma-client.js';
import { runInTenantTransaction } from '../core/tenancy/tenant-transaction.js';
import { importVaccines } from './catalog/import-vaccines.js';
import { SBIM_2026_PRIVATE_VACCINES } from './catalog/sbim-2026.js';
import { isFrozen, lockedTenantPhase, tenantPhase } from '../core/tenancy/tenant-active.js';

// Cadastra no catálogo as vacinas dos Calendários SBIm 2026/2027 da rede privada (lista aprovada pelo
// proprietário em 21/11/2026). Uso: pnpm --filter @sl/api catalog:import-vaccines [--dry-run] [--yes]
config({ path: new URL('../../../../.env', import.meta.url), quiet: true });

const HELP = `Uso: pnpm --filter @sl/api catalog:import-vaccines [opções]

Cadastra no catálogo as 26 vacinas dos Calendários de Vacinação SBIm 2026/2027 disponíveis nos
serviços privados de vacinação. As que já existem na rede (mesmo nome) ficam como estão; rodar de
novo não duplica nada. Cada vacina nova entra na auditoria, sem ator, com a origem do comando.
As apresentações (fabricante, GTIN) continuam no cadastro das telas.

Conecta com DATABASE_MIGRATION_URL (papel de migração).
  --dry-run          mostra o que seria cadastrado, sem gravar
  --tenant-id <id>   rede de destino (obrigatório quando o banco tem mais de uma rede)
  --yes              confirma sem perguntar (obrigatório fora de um terminal)
  --help             esta ajuda`;

const out = (line = ''): void => {
  process.stdout.write(`${line}\n`);
};

async function main(): Promise<number> {
  const values = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
      'tenant-id': { type: 'string' },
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
  const url = process.env.DATABASE_MIGRATION_URL;
  if (!url) {
    console.error('DATABASE_MIGRATION_URL ausente (papel de migração). Configure o .env da raiz.');
    return 1;
  }
  const owner = createPrismaClient(url);
  try {
    const tenants = await owner.tenant.findMany({
      select: {
        id: true,
        name: true,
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
      console.error(
        tenants.length === 0
          ? 'Nenhuma rede no banco: rode o admin:bootstrap antes.'
          : 'Informe a rede com --tenant-id (o banco tem mais de uma, ou o id não existe).',
      );
      return 1;
    }
    // ADR-0034: a rede em encerramento, lacrada ou eliminada não recebe dado novo.
    if (isFrozen(tenantPhase(tenant))) {
      console.error(`A rede "${tenant.name}" está em encerramento ou encerrada (ADR-0034): nada foi gravado.`);
      return 1;
    }
    const preview = await runInTenantTransaction(owner, { tenantId: tenant.id }, (tx) =>
      importVaccines(tx, tenant.id, SBIM_2026_PRIVATE_VACCINES, { dryRun: true }),
    );
    out(`Banco: ${databaseNameOf(url)} · Rede: ${tenant.name}`);
    out(`Novas (${preview.created.length}): ${preview.created.join('; ') || '—'}`);
    out(
      `Recebem a linha do cartão ou o código do SI-PNI (${preview.grouped.length}): ${preview.grouped.join('; ') || '—'}`,
    );
    out(`Já existem (${preview.skipped.length}): ${preview.skipped.join('; ') || '—'}`);
    const changes = preview.created.length + preview.grouped.length;
    if (values['dry-run'] || changes === 0) return 0;
    if (!values.yes) {
      if (!process.stdin.isTTY) {
        console.error('Fora de um terminal, confirme com --yes.');
        return 1;
      }
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = (await rl.question(`Gravar ${changes} mudanças no catálogo? [s/N] `)).trim().toLowerCase();
      rl.close();
      if (answer !== 's') {
        out('Nada foi gravado.');
        return 0;
      }
    }
    // ADR-0034: a rede pode ter entrado em encerramento enquanto o terminal esperava a confirmação. A fase é conferida
    // de novo na transação que grava, com a linha da rede travada (o começo do encerramento espera esta transação).
    const result = await runInTenantTransaction(owner, { tenantId: tenant.id }, async (tx) => {
      if (isFrozen(await lockedTenantPhase(tx, tenant.id))) return null;
      return importVaccines(tx, tenant.id, SBIM_2026_PRIVATE_VACCINES);
    });
    if (!result) {
      console.error(`A rede "${tenant.name}" entrou em encerramento (ADR-0034): nada foi gravado.`);
      return 1;
    }
    out(
      `Cadastradas: ${result.created.length} · com a linha do cartão ou o código do SI-PNI: ${result.grouped.length} · sem mudança: ${result.skipped.length}.`,
    );
    return 0;
  } finally {
    await owner.$disconnect();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  },
);
