import { addDays, ApplicationOptionsSchema, localDateTimeOf } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInTenantTransaction, type TenantTransactionClient } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { signInAdmin, signInWith } from '../support/admin.js';
import { semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { chave, semearFamilia } from '../support/patients.js';
import { semearSuprimentos } from '../support/supplies.js';

/**
 * C-24 (`.ai/architecture/M06-revisao-financeiro.md`, 6.2): o tempo do painel gerencial com a massa de desempenho de uma
 * rede com 5 mil pessoas em 12 meses, nas 4 unidades da rede de teste. São 60 mil aplicações, cada uma com o direito de
 * dose e o consumo no razão, e 20 mil vendas confirmadas, espalhadas por 365 dias. A massa é clonada por SQL, como dono,
 * a partir de uma aplicação e de uma venda feitas pela API.
 *
 * Meta (p95): o painel e o detalhamento em até 500 ms, por unidade e da rede, com 366 dias.
 * (ADR-0056) A mesma massa mede o Contábil com o mês aberto, em que tudo é calculado na hora: até 2 s.
 * Fora da suíte padrão (lenta): `SL_PERF=1 pnpm --filter @sl/api exec vitest run test/perf/dashboard.perf.test.ts`.
 */
const enabled = process.env.SL_PERF === '1';
const APLICACOES = Number(process.env.SL_PERF_APPLICATIONS ?? 60_000);
const VENDAS = Number(process.env.SL_PERF_SALES ?? 20_000);
const DIAS = 365;
const RODADAS = 7;
const META_MS = 500;
const META_CONTABIL_MS = 2_000;
/** A conferência do fechamento lê tudo o que está aberto: aqui, um ano inteiro sem fechar e 25 mil vendas. */
const META_FECHAMENTO_MS = 4_000;

async function colunas(tx: TenantTransactionClient, tabela: string): Promise<string[]> {
  const rows = await tx.$queryRaw<{ column_name: string }[]>`
    SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ${tabela} ORDER BY ordinal_position`;
  return rows.map((row) => row.column_name);
}
async function clonar(tx: TenantTransactionClient, tabela: string, baseId: string, trocas: Record<string, string>) {
  const cols = await colunas(tx, tabela);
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

describe.skipIf(!enabled)('desempenho do painel gerencial (5 mil pessoas, 12 meses)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let mcz: string;
  let hoje: string;
  const resultados: string[] = [];

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    mcz = net.manager.unitIds[0]!;
    const unidade = await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: mcz } }));
    hoje = localDateTimeOf(t.clock.now(), unidade.timezone).date;
    const familia = await semearFamilia(admin, 'A', t.clock.now());
    const sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
    const com = await semearComercial(admin, 'A', mcz, unidade.legalEntityId, sup.vacinaId, familia);
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
    const na = { headers: { ...chave().headers, 'X-Unit-Id': mcz } };
    const opcoes = ApplicationOptionsSchema.parse(
      (await gerente.get(`/applications/options?unitId=${mcz}&entitlementId=${com.direitoId}`, na)).body,
    );
    const aplicada = await gerente.post(
      '/applications',
      {
        unitId: mcz,
        entitlementId: com.direitoId,
        lotId: sup.loteId,
        dose: 'D1',
        route: 'intramuscular',
        site: 'left_vastus_lateralis',
        screeningVersion: opcoes.screening.version,
        screening: opcoes.screening.questions.map((q) => ({
          questionId: q.id,
          answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
        })),
        guardianId: familia.maeId,
      },
      chave(),
    );
    expectStatus(aplicada, 201);
    const aplicacaoId = (aplicada.body as { id: string }).id;
    const unidades = net.units.map((u) => u.id);
    // ADR-0055 §4: vendas de pacote com a nota por dose, para o balcão.
    const vacina = (await admin.get(`/vaccines/${sup.vacinaId}`)).body as { version: number };
    expectStatus(
      await admin.patch(`/vaccines/${sup.vacinaId}`, { version: vacina.version, cardGroup: 'influenza' }),
      200,
    );
    const criado = await admin.post(
      '/vaccine-packages',
      { name: 'Pacote da massa', items: [{ vaccineId: sup.vacinaId, doses: 3 }] },
      chave(),
    );
    expectStatus(criado, 201);
    const pacoteId = (criado.body as { id: string }).id;
    expectStatus(
      await admin.post(
        '/sale-prices',
        { itemKind: 'package', itemId: pacoteId, unitId: null, price: '300.00' },
        chave(),
      ),
      201,
    );
    const termo = await admin.post('/package-terms', { body: 'Termo de adesão ao pacote de vacinação (teste).' });
    expectStatus(await admin.post(`/package-terms/${(termo.body as { id: string }).id}/publish`), 200);
    const outra = await semearFamilia(admin, 'B', t.clock.now());
    const rascunho = await admin.post(
      '/sales',
      {
        unitId: mcz,
        payerPersonId: outra.maeId,
        items: [{ itemKind: 'package', itemId: pacoteId, beneficiaryPersonId: outra.filhoId, quantity: 1 }],
      },
      { headers: { ...chave().headers, 'X-Unit-Id': mcz } },
    );
    expectStatus(rascunho, 201);
    const vendaPacote = rascunho.body as { id: string; version: number };
    expectStatus(
      await admin.post(
        `/sales/${vendaPacote.id}/confirm`,
        { version: vendaPacote.version },
        { headers: { ...chave().headers, 'X-Unit-Id': mcz } },
      ),
      200,
    );
    await runInTenantTransaction(
      owner,
      { tenantId: net.tenantId },
      async (tx) => {
        // ADR-0055: a massa entra por fora da aplicação; a receita dela é clonada embaixo, já na venda certa.
        await tx.$executeRawUnsafe(
          'ALTER TABLE vaccine_applications DISABLE TRIGGER vaccine_applications_revenue_applied',
        );
        const base = await tx.vaccineApplication.findUniqueOrThrow({ where: { id: aplicacaoId } });
        await tx.$executeRawUnsafe(
          `CREATE TEMP TABLE semente ON COMMIT DROP AS
             SELECT g, uuidv7() AS ent_id, uuidv7() AS mov_id, uuidv7() AS app_id,
                    ($1::uuid[])[1 + g % array_length($1::uuid[], 1)] AS unit_id,
                    now() - (g % ${String(DIAS)}) * interval '1 day' - (g % 600) * interval '1 minute' AS at
               FROM generate_series(1, ${String(APLICACOES)}) AS g`,
          unidades,
        );
        await clonar(tx, 'dose_entitlements', base.entitlementId, {
          id: 's.ent_id',
          dose_index: '1000 + s.g',
          created_at: 's.at',
          sold_unit_id: 's.unit_id',
          application_unit_id: 's.unit_id',
        });
        await clonar(tx, 'stock_movements', base.stockMovementId, {
          id: 's.mov_id',
          unit_id: 's.unit_id',
          recorded_at: 's.at',
        });
        await clonar(tx, 'vaccine_applications', aplicacaoId, {
          id: 's.app_id',
          unit_id: 's.unit_id',
          entitlement_id: 's.ent_id',
          stock_movement_id: 's.mov_id',
          applied_at: 's.at',
          created_at: 's.at',
        });
        await tx.$executeRawUnsafe('DROP TABLE semente');
        await tx.$executeRawUnsafe(
          `CREATE TEMP TABLE semente ON COMMIT DROP AS
             SELECT g, uuidv7() AS id, ($1::uuid[])[1 + g % array_length($1::uuid[], 1)] AS unit_id,
                    now() - (g % ${String(DIAS)}) * interval '1 day' - (g % 600) * interval '1 minute' AS at
               FROM generate_series(1, ${String(VENDAS)}) AS g`,
          unidades,
        );
        await clonar(tx, 'sales', com.vendaId, {
          id: 's.id',
          unit_id: 's.unit_id',
          number: '1000000 + s.g',
          created_at: 's.at',
          updated_at: 's.at',
          confirmed_at: 's.at',
        });
        // Cada venda com um pagamento e, em média, três doses aplicadas: o adiantamento e a receita por aplicação.
        // Os gatilhos do pagamento (caixa, totais e recibo) não são o que se mede aqui.
        await tx.$executeRawUnsafe('ALTER TABLE sale_payments DISABLE TRIGGER USER');
        const pagamento = await tx.salePayment.findFirstOrThrow({ where: { method: 'cash' }, select: { id: true } });
        await clonar(tx, 'sale_payments', pagamento.id, {
          id: 'uuidv7()',
          sale_id: 's.id',
          received_at: 's.at',
          amount: '30',
          tendered: '30',
          change_amount: '0',
          receipt_number: '1000000 + s.g',
        });
        await tx.$executeRawUnsafe('ALTER TABLE sale_payments ENABLE TRIGGER USER');
        await tx.$executeRawUnsafe(
          `INSERT INTO sale_revenue_entries (tenant_id, sale_id, sale_item_id, entitlement_id, application_id, unit_id,
             legal_entity_id, applied_unit_id, kind, doses, amount, recognized_on, origin_on)
           SELECT a.tenant_id, s.id, e.sale_item_id, a.entitlement_id, a.id, a.unit_id, v.legal_entity_id, a.unit_id,
                  'dose_applied', 1, 9, (a.applied_at AT TIME ZONE 'America/Maceio')::date,
                  (a.applied_at AT TIME ZONE 'America/Maceio')::date
             FROM (SELECT x.*, row_number() OVER (ORDER BY x.id) AS g FROM vaccine_applications x WHERE x.id <> $1::uuid) a
             JOIN semente s ON s.g = 1 + a.g % ${String(VENDAS)}
             JOIN sales v ON v.id = s.id
             JOIN dose_entitlements e ON e.id = a.entitlement_id`,
          aplicacaoId,
        );
        await tx.$executeRawUnsafe(
          'ALTER TABLE vaccine_applications ENABLE TRIGGER vaccine_applications_revenue_applied',
        );
        await tx.$executeRawUnsafe(
          'ANALYZE vaccine_applications, stock_movements, dose_entitlements, sales, sale_payments, sale_revenue_entries',
        );
      },
      { timeout: 900_000, maxWait: 30_000 },
    );
    await runInTenantTransaction(
      owner,
      { tenantId: net.tenantId },
      async (tx) => {
        // Um quarto das vendas a mais: pacote quitado com a nota em cada dose, tudo na unidade do balcão.
        await tx.$executeRawUnsafe(
          `CREATE TEMP TABLE semente ON COMMIT DROP AS
             SELECT g, uuidv7() AS id, uuidv7() AS item_id,
                    now() - (g % ${String(DIAS)}) * interval '1 day' - (g % 600) * interval '1 minute' AS at
               FROM generate_series(1, ${String(Math.floor(VENDAS / 4))}) AS g`,
        );
        const item = await tx.saleItem.findFirstOrThrow({ where: { saleId: vendaPacote.id }, select: { id: true } });
        const direitos = await tx.doseEntitlement.findMany({
          where: { saleId: vendaPacote.id },
          select: { id: true },
        });
        const tabelas = ['sales', 'sale_items', 'dose_entitlements'];
        for (const tabela of tabelas) await tx.$executeRawUnsafe(`ALTER TABLE ${tabela} DISABLE TRIGGER USER`);
        await clonar(tx, 'sales', vendaPacote.id, {
          id: 's.id',
          number: '2000000 + s.g',
          created_at: 's.at',
          updated_at: 's.at',
          confirmed_at: 's.at',
          paid_total: '300',
          payment_status: "'paid'",
          package_note_timing: "'application'",
        });
        await clonar(tx, 'sale_items', item.id, { id: 's.item_id', sale_id: 's.id' });
        for (const direito of direitos) {
          await clonar(tx, 'dose_entitlements', direito.id, {
            id: 'uuidv7()',
            sale_id: 's.id',
            sale_item_id: 's.item_id',
            created_at: 's.at',
          });
        }
        for (const tabela of tabelas) await tx.$executeRawUnsafe(`ALTER TABLE ${tabela} ENABLE TRIGGER USER`);
        await tx.$executeRawUnsafe('ANALYZE sales, sale_items, dose_entitlements');
        // 200 bens em uso o ano todo (ADR-0058): a depreciação é calculada a cada leitura do diário.
        await tx.$executeRawUnsafe(
          `INSERT INTO fixed_assets (tenant_id, number, source, unit_id, legal_entity_id, name, kind, use, cost, acquired_on,
             in_service_on, life_months, created_by)
           SELECT u.tenant_id, 1000 + g, 'prior', u.id, u.legal_entity_id, 'Bem ' || g, 'furniture', 'administrative', 1000 + g,
                  current_date - ${String(DIAS)}, current_date - ${String(DIAS)}, 120,
                  (SELECT w.id FROM users w WHERE w.tenant_id = u.tenant_id ORDER BY w.id LIMIT 1)
             FROM generate_series(1, 200) AS g JOIN units u ON u.id = $1::uuid`,
          mcz,
        );
        await tx.$executeRawUnsafe('ANALYZE fixed_assets');
      },
      { timeout: 900_000, maxWait: 30_000 },
    );
  }, 1_200_000);

  afterAll(async () => {
    console.warn(resultados.join('\n'));
    await t.close();
    await owner.$disconnect();
  });

  const medir = async (rotulo: string, url: string) => {
    const amostras: number[] = [];
    for (let i = 0; i < RODADAS; i += 1) {
      const comeco = performance.now();
      expectStatus(await admin.get(url), 200);
      amostras.push(performance.now() - comeco);
    }
    const valor = Math.round(p95(amostras));
    resultados.push(`${String(valor).padStart(5)} ms  ${rotulo}`);
    return valor;
  };
  it('balcão por unidade e busca de venda em até 500 ms (p95)', async () => {
    t.env.SALES_DESK_UNITS = mcz;
    for (const text of ['', '1000004']) {
      const amostras: number[] = [];
      for (let i = 0; i < RODADAS; i++) {
        const start = performance.now();
        const result = await admin.post('/sales-desk/query', { unitId: mcz, text }, { headers: { 'X-Unit-Id': mcz } });
        expectStatus(result, 200);
        amostras.push(performance.now() - start);
        const data = result.body as { total: number; rows: unknown[] };
        expect(data.rows.length).toBeLessThanOrEqual(25);
        if (!text) expect(data.total).toBeGreaterThan(0);
      }
      const value = Math.round(p95(amostras));
      resultados.push(String(value) + ' ms  balcão ' + (text ? 'busca por número' : 'primeira página'));
      expect(value).toBeLessThanOrEqual(META_MS);
    }
  }, 60000);
  const periodo = () => `from=${addDays(hoje, -365)}&to=${hoje}`;

  it.each([
    ['rede, painel por mês', () => `/dashboard/management?${periodo()}&groupBy=month`],
    ['rede, painel por dia, ano anterior', () => `/dashboard/management?${periodo()}&groupBy=day&compare=last_year`],
    ['unidade, painel por semana', () => `/dashboard/management?${periodo()}&groupBy=week&unitId=${mcz}`],
    [
      'rede, total vendido por forma de pagamento',
      () => `/dashboard/management/breakdown?${periodo()}&indicator=sales_total&dimension=payment_method`,
    ],
    [
      'rede, receita por vacina',
      () => `/dashboard/management/breakdown?${periodo()}&indicator=net_revenue&dimension=vaccine`,
    ],
    ['rede, adiantamento de clientes', () => `/finance/customer-advances?month=${hoje.slice(0, 7)}`],
    ['rede, vendas com adiantamento', () => `/finance/customer-advances/sales?month=${hoje.slice(0, 7)}`],
    ['rede, antecipação de CBS e IBS', () => `/fiscal/advance-taxes?month=${hoje.slice(0, 7)}`],
    ['rede, antecipação venda a venda', () => `/fiscal/advance-taxes/sales?month=${hoje.slice(0, 7)}`],
    [
      'rede, custo por vacina',
      () => `/dashboard/management/breakdown?${periodo()}&indicator=vaccine_cost&dimension=vaccine`,
    ],
    [
      'unidade, doses aplicadas por dia',
      () => `/dashboard/management/breakdown?${periodo()}&indicator=doses_applied&dimension=day&unitId=${mcz}`,
    ],
  ])('%s em até 500 ms (p95)', async (rotulo, url) => {
    expect(await medir(rotulo, url())).toBeLessThanOrEqual(META_MS);
  });

  it('a apuração e as retenções do mês em até 2 s (p95)', async () => {
    const mes = hoje.slice(0, 7);
    const { company } = (await admin.get(`/fiscal/assessments?month=${mes}`)).body as { company: { root: string } };
    const lentas: string[] = [];
    for (const [rotulo, url] of [
      ['fiscal, apuração de CBS e IBS', `/fiscal/assessments?month=${mes}`],
      [
        'fiscal, vacina separada da aplicação',
        `/fiscal/assessments/split?company=${company.root}&month=${mes}&applicationFee=30.00`,
      ],
      ['fiscal, retenções na fonte', `/fiscal/withholdings?month=${mes}`],
    ] as const) {
      const valor = await medir(rotulo, url);
      if (valor > META_CONTABIL_MS) lentas.push(`${rotulo}: ${String(valor)} ms`);
    }
    expect(lentas).toEqual([]);
  }, 300_000);

  it('o Contábil com um ano aberto em até 2 s, e a conferência do fechamento em até 4 s (p95)', async () => {
    const mes = hoje.slice(0, 7);
    const [ano, numero] = mes.split('-').map(Number) as [number, number];
    const inicio = new Date(Date.UTC(ano, numero - 12, 1)).toISOString().slice(0, 7);
    const de = inicio < '2026-01' ? '2026-01' : inicio;
    expectStatus(await admin.put('/accounting/settings', { startMonth: de }), 200);
    const contexto = (await admin.get('/accounting/context')).body as { companies: { root: string }[] };
    const empresa = `company=${contexto.companies[0]!.root}`;
    const consultas: [string, string][] = [
      ['contábil, DRE do mês', `/accounting/income-statement?${empresa}&from=${mes}&to=${mes}`],
      ['contábil, DRE desde o início', `/accounting/income-statement?${empresa}&from=${de}&to=${mes}`],
      ['contábil, diário do mês', `/accounting/entries?${empresa}&month=${mes}&limit=50`],
      ['contábil, balancete do mês', `/accounting/trial-balance?${empresa}&month=${mes}`],
      ['contábil, fechamento com as pendências', '/accounting/closings'],
      ['contábil, perdas', `/accounting/losses?${empresa}`],
      ['contábil, imobilizado do mês', `/accounting/fixed-assets?${empresa}&month=${mes}`],
    ];
    const lentas: string[] = [];
    for (const [rotulo, url] of consultas) {
      const valor = await medir(rotulo, url);
      const meta = url === '/accounting/closings' ? META_FECHAMENTO_MS : META_CONTABIL_MS;
      if (valor > meta) lentas.push(`${rotulo}: ${String(valor)} ms`);
    }
    expect(lentas).toEqual([]);
  }, 300_000);
});
