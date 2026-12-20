import { addDays, BANK_STATEMENT_FILE_TYPE, BankSuggestionListSchema, localDateTimeOf } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInTenantTransaction, type TenantTransactionClient } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { signInAdmin } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

/**
 * ADR-0059: o tempo da conciliação numa conta com 12 mil baixas em um ano (cerca de 33 por dia), quase todas já conciliadas com
 * o extrato, mil lançamentos do banco à espera, 500 baixas que o banco não mostrou e 3 mil contas em aberto. A massa é clonada
 * por SQL, como dono, a partir de uma baixa feita pela API.
 *
 * Metas (p95): as telas em até 500 ms, as sugestões em até 1 s e, em até 5 s, conciliar 50 sugestões de uma vez
 * ou enviar um extrato de 5.000 lançamentos.
 * Fora da suíte padrão (lenta): `SL_PERF=1 pnpm --filter @sl/api exec vitest run test/perf/bank-reconciliation.perf.test.ts`.
 */
const enabled = process.env.SL_PERF === '1';
const CONCILIADAS = 11_500;
const SO_NO_CRM = 500;
const A_CONCILIAR = 1_000;
const EM_ABERTO = 3_000;
const RODADAS = 5;
const META_MS = 500;
const META_SUGESTOES_MS = 1_000;
const META_LOTE_MS = 5_000;
const META_ENVIO_MS = 5_000;

async function clonar(tx: TenantTransactionClient, tabela: string, baseId: string, trocas: Record<string, string>) {
  const rows = await tx.$queryRaw<{ column_name: string }[]>`
    SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ${tabela} ORDER BY ordinal_position`;
  const cols = rows.map((row) => row.column_name);
  const select = cols.map((c) => trocas[c] ?? `b.${c}`).join(', ');
  return tx.$executeRawUnsafe(
    `INSERT INTO ${tabela} (${cols.join(', ')}) SELECT ${select} FROM ${tabela} b CROSS JOIN semente s WHERE b.id = $1::uuid`,
    baseId,
  );
}
const p95 = (amostras: number[]) => {
  const ordenadas = [...amostras].sort((a, b) => a - b);
  return ordenadas[Math.min(ordenadas.length - 1, Math.ceil(ordenadas.length * 0.95) - 1)]!;
};

describe.skipIf(!enabled)('desempenho da conciliação bancária (12 mil baixas em um ano)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let conta: string;
  let hoje: string;
  const resultados: string[] = [];
  const ofx = (lancamentos: { on: string; amount: string; memo: string }[], from: string, to: string) =>
    Buffer.from(
      [
        'OFXHEADER:100\r\nDATA:OFXSGML\r\n\r\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>BRL',
        '<BANKACCTFROM><BANKID>0001<BRANCHID>1234-5<ACCTID>12345-6<ACCTTYPE>CHECKING</BANKACCTFROM>',
        `<BANKTRANLIST><DTSTART>${from.replaceAll('-', '')}<DTEND>${to.replaceAll('-', '')}`,
        ...lancamentos.map(
          (l, i) =>
            `<STMTTRN><TRNTYPE>OTHER<DTPOSTED>${l.on.replaceAll('-', '')}<TRNAMT>${l.amount}<FITID>${i + 1}<MEMO>${l.memo}</STMTTRN>`,
        ),
        `</BANKTRANLIST><LEDGERBAL><BALAMT>1000.00<DTASOF>${to.replaceAll('-', '')}</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`,
      ].join('\r\n'),
    );
  const enviar = (arquivo: Buffer) =>
    admin.post(`/finance/bank-reconciliation/statements?accountId=${conta}`, arquivo, {
      headers: { 'Content-Type': BANK_STATEMENT_FILE_TYPE },
    });
  const criar = async (path: string, body: object) => {
    const res = await admin.post(path, body, chave());
    expectStatus(res, 201);
    return res.body as { id?: string; items?: { id: string }[] };
  };

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    const unidade = await inTenant(owner, net.tenantId, (tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: net.manager.unitIds[0]! } }),
    );
    hoje = localDateTimeOf(t.clock.now(), unidade.timezone).date;
    conta = (
      await criar('/finance/accounts', {
        kind: 'bank',
        legalEntityId: unidade.legalEntityId,
        bankCode: '001',
        branch: '1234-5',
        accountNumber: '12345-6',
        name: 'Conta principal',
      })
    ).id!;
    const categoryId = (await criar('/finance/categories', { direction: 'income', name: 'Receitas diversas' })).id!;
    const titulo = async () =>
      (
        await criar('/finance/titles', {
          direction: 'receivable',
          unitId: unidade.id,
          counterparty: { kind: 'other', name: 'Parceiro Fictício' },
          categoryId,
          description: 'Aluguel da sala',
          dueOn: hoje,
          amount: '100.00',
        })
      ).items![0]!.id;
    const [pago, aberto] = [await titulo(), await titulo()];
    const lote = (
      await criar('/finance/settlement-batches', {
        accountId: conta,
        settledOn: hoje,
        lines: [{ titleId: pago, principal: '100.00' }],
      })
    ).id!;
    expectStatus(await enviar(ofx([{ on: hoje, amount: '100.00', memo: 'PIX' }], addDays(hoje, -364), hoje)), 201);

    await runInTenantTransaction(
      owner,
      { tenantId: net.tenantId, userId: net.admin.id },
      async (tx) => {
        const movimento = await tx.financeMovement.findFirstOrThrow({ where: { settlementBatchId: lote } });
        const baixa = await tx.financeSettlement.findFirstOrThrow({ where: { batchId: lote } });
        const linha = await tx.bankStatementLine.findFirstOrThrow({ where: { accountId: conta } });
        await tx.$executeRaw`
          CREATE TEMP TABLE semente ON COMMIT DROP AS
          SELECT n, uuidv7() AS titulo, uuidv7() AS lote, uuidv7() AS baixa, uuidv7() AS movimento, uuidv7() AS linha,
                 uuidv7() AS par, ${hoje}::date - (n % 365) AS dia, (50 + n % 400 + (n % 100) / 100.0)::numeric(14,2) AS valor
            FROM generate_series(1, ${CONCILIADAS + SO_NO_CRM}::int) n`;
        await clonar(tx, 'finance_titles', pago, {
          id: 's.titulo',
          amount: 's.valor',
          settled_amount: 's.valor',
          due_on: 's.dia',
          issued_on: 's.dia',
        });
        await clonar(tx, 'finance_settlement_batches', lote, { id: 's.lote', amount: 's.valor', settled_on: 's.dia' });
        await clonar(tx, 'finance_settlements', baixa.id, {
          id: 's.baixa',
          batch_id: 's.lote',
          title_id: 's.titulo',
          principal: 's.valor',
          amount: 's.valor',
        });
        await clonar(tx, 'finance_movements', movimento.id, {
          id: 's.movimento',
          settlement_batch_id: 's.lote',
          amount: 's.valor',
          business_date: 's.dia',
        });
        await tx.$executeRaw`DELETE FROM semente WHERE n > ${CONCILIADAS}::int`;
        // Um extrato aceita 5.000 lançamentos: a massa vem em extratos de mil.
        await tx.$executeRaw`ALTER TABLE semente ADD COLUMN extrato uuid`;
        const extratos = async () => {
          await tx.$executeRaw`
            UPDATE semente s SET extrato = e.id, n = s.n % 1000
              FROM (SELECT x.g, uuidv7() AS id FROM (SELECT DISTINCT n / 1000 AS g FROM semente) x) e WHERE e.g = s.n / 1000`;
          await tx.$executeRaw`
            INSERT INTO bank_statement_imports (tenant_id, id, account_id, file_hash, period_start, period_end, line_count, added_count, imported_by)
            SELECT ${net.tenantId}::uuid, extrato, ${conta}::uuid, encode(sha256(extrato::text::bytea), 'hex'), min(dia), max(dia),
                   count(*)::int, count(*)::int, ${net.admin.id}::uuid FROM semente GROUP BY extrato`;
        };
        await extratos();
        await clonar(tx, 'bank_statement_lines', linha.id, {
          id: 's.linha',
          import_id: 's.extrato',
          position: 's.n',
          posted_on: 's.dia',
          amount: 's.valor',
          fit_id: "'C' || s.linha",
        });
        await tx.$executeRaw`
          INSERT INTO bank_reconciliations (tenant_id, id, account_id, kind, created_by)
          SELECT ${net.tenantId}::uuid, par, ${conta}::uuid, 'match', ${net.admin.id}::uuid FROM semente`;
        await tx.$executeRaw`
          INSERT INTO bank_reconciliation_items (tenant_id, reconciliation_id, line_id, movement_id, amount)
          SELECT ${net.tenantId}::uuid, par, linha, NULL::uuid, valor FROM semente
          UNION ALL SELECT ${net.tenantId}::uuid, par, NULL::uuid, movimento, valor FROM semente`;
        await tx.$executeRaw`TRUNCATE semente`;
        await tx.$executeRaw`
          INSERT INTO semente (n, titulo, linha, dia, valor)
          SELECT n, uuidv7(), uuidv7(), ${hoje}::date - (n % 60), (50 + n % 400 + (n % 100) / 100.0)::numeric(14,2)
            FROM generate_series(20001, ${20_000 + EM_ABERTO}::int) n`;
        await clonar(tx, 'finance_titles', aberto, {
          id: 's.titulo',
          amount: 's.valor',
          due_on: 's.dia',
          issued_on: 's.dia',
        });
        await tx.$executeRaw`DELETE FROM semente WHERE n > ${20_000 + A_CONCILIAR}::int`;
        await extratos();
        await clonar(tx, 'bank_statement_lines', linha.id, {
          id: 's.linha',
          import_id: 's.extrato',
          position: 's.n',
          posted_on: 's.dia',
          amount: 's.valor',
          fit_id: "'P' || s.linha",
        });
      },
      { timeout: 600_000 },
    );
    await owner.$executeRaw`ANALYZE`;
  }, 900_000);
  afterAll(async () => {
    console.warn(resultados.join('\n'));
    await t?.close();
    await owner.$disconnect();
  });

  const medir = async (nome: string, meta: number, chamar: () => Promise<unknown>, rodadas = RODADAS) => {
    const amostras: number[] = [];
    for (let i = 0; i < rodadas; i += 1) {
      const inicio = performance.now();
      await chamar();
      amostras.push(performance.now() - inicio);
    }
    resultados.push(`${nome}: p95 ${p95(amostras).toFixed(0)} ms (meta ${meta} ms)`);
    expect.soft(p95(amostras), nome).toBeLessThan(meta);
  };
  const ler = (path: string) => async () => {
    const res = await admin.get(path);
    expectStatus(res, 200);
    return res.body as unknown;
  };

  it('mede as telas, as sugestões e o envio', async () => {
    const base = '/finance/bank-reconciliation';
    await medir('contas e saldos', META_MS, ler(`${base}/accounts`));
    for (const status of ['pending', 'reconciled', 'ignored']) {
      await medir(`lançamentos ${status}`, META_MS, ler(`${base}/lines?accountId=${conta}&status=${status}`));
    }
    await medir('só no CRM', META_MS, ler(`${base}/movements?accountId=${conta}&covered=true`));
    const linha = await inTenant(owner, net.tenantId, (tx) =>
      tx.bankStatementLine.findFirstOrThrow({ where: { accountId: conta, fitId: { startsWith: 'P' } } }),
    );
    await medir('destinos de um lançamento', META_MS, ler(`${base}/lines/${linha.id}/options`));
    await medir('sugestões', META_SUGESTOES_MS, ler(`${base}/suggestions?accountId=${conta}`));
    const sugestoes = BankSuggestionListSchema.parse(await ler(`${base}/suggestions?accountId=${conta}`)());
    resultados.push(`sugestões na massa: ${sugestoes.items.length}`);
    await medir(
      'conciliar 50 sugestões',
      META_LOTE_MS,
      async () =>
        expectStatus(
          await admin.post(
            `${base}/reconciliations`,
            {
              accountId: conta,
              items: sugestoes.items.map((s) => ({ lineIds: [s.line.id], resolution: s.resolution })),
            },
            chave(),
          ),
          201,
        ),
      1,
    );
    const mes = hoje.slice(0, 7);
    await medir('cartões do mês', META_MS, ler(`/finance/card-receivables?month=${mes}`));
    await medir('despesas sem documento', META_MS, ler(`/finance/missing-documents?month=${mes}`));
    const arquivo = ofx(
      Array.from({ length: 5_000 }, (_, i) => ({
        on: addDays(hoje, -(i % 365)),
        amount: `-${(i % 900) + 1}.37`,
        memo: `COMPRA ${i}`,
      })),
      addDays(hoje, -364),
      hoje,
    );
    await medir('envio de 5.000 lançamentos', META_ENVIO_MS, async () => expectStatus(await enviar(arquivo), 201), 1);
    await medir('contas e saldos com 18 mil lançamentos', META_MS, ler(`${base}/accounts`));
  }, 600_000);
});
