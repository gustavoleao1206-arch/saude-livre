import {
  nfeAccessKeyCheckDigit,
  STOCK_ASSISTANT_CATALOG,
  STOCK_ASSISTANT_MAX_ROWS,
  STOCK_ASSISTANT_QUESTIONS,
  StockAssistantAnswerSchema,
  StockBalancePageSchema,
  StockInsightsSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, signInAdmin, systemRoleIds } from '../support/admin.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  FakeClock,
  type TestApp,
  type TestBrowser,
} from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';
import { noMovementRows } from '../../src/modules/stock/stock-signals.js';
import { todayIn } from '../../src/modules/stock/stock-views.js';

const DAY = 86_400_000;
const CNPJ = '11444777000161';
const nfeKey = (number: number) => {
  const first43 = `272611${CNPJ}55001${String(number).padStart(9, '0')}1${'12345678'}`;
  return first43 + String(nfeAccessKeyCheckDigit(first43));
};
/**
 * O relógio do teste é o real: o razão grava `recorded_at` pelo relógio do banco, e os meses dos gráficos precisam
 * bater com ele.
 */
const NOW = new Date();
const isoDay = (plusDays: number) => todayIn('America/Maceio', new Date(NOW.getTime() + plusDays * DAY));
const thisMonth = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Maceio', year: 'numeric', month: '2-digit' })
    .format(NOW)
    .slice(0, 7);

/**
 * ADR-0045, etapa 5: os gráficos gerenciais (seção 44) e o assistente sem IA (seção 45). Só leitura, só com o que o
 * sistema já tem; custo e margem só com `stock.costs.read`; previsão marcada como estimativa. Dados sintéticos.
 */
describe('ADR-0045 etapa 5: gráficos e assistente do estoque (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let mcz: string;
  let rec: string;
  let supplierId: string;
  let vaccineId: string;
  let productId: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp({ clock: new FakeClock(NOW) });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    mcz = net.manager.unitIds[0]!;
    rec = net.manager.unitIds[1]!;
    supplierId = (
      (await admin.post('/suppliers', { cnpj: CNPJ, corporateName: 'Distribuidora Fictícia Ltda' }, chave())).body as {
        id: string;
      }
    ).id;
    vaccineId = (
      (await admin.post('/vaccines', { name: 'Hepatite B', route: 'intramuscular' }, chave())).body as { id: string }
    ).id;
    productId = (
      (
        await admin.post(
          '/vaccine-products',
          {
            vaccineId,
            manufacturer: 'Fabricante Fictício',
            tradeName: 'Hepatite B dose única',
            anvisaRegistration: '1234567890123',
            dosesPerVial: 1,
            vialsPerPack: 10,
          },
          chave(),
        )
      ).body as { id: string }
    ).id;
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const cnpjOf = (id: string) =>
    inTenant(owner, net.tenantId, async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id }, select: { legalEntityId: true } });
      return (await tx.legalEntity.findUniqueOrThrow({ where: { id: unit.legalEntityId }, select: { cnpj: true } }))
        .cnpj;
    });
  /** Recebe `doses` doses a R$ 10,00 cada, em lotes de 10, vencendo em `days` dias. */
  const receive = async (unitId: string, number: number, doses: number, prefix: string, days = 365) => {
    const lots = Array.from({ length: doses / 10 }, (_, i) => ({
      lotNumber: `${prefix}${String(i + 1)}`,
      expiresOn: isoDay(days),
      doses: 10,
    }));
    expectStatus(
      await admin.post(
        '/stock/receipts',
        {
          unitId,
          supplierId,
          invoice: {
            accessKey: nfeKey(number),
            number,
            series: 1,
            issuedOn: isoDay(-1),
            issuerCnpj: CNPJ,
            recipientCnpj: await cnpjOf(unitId),
            total: `${String(doses * 10)}.00`,
          },
          arrivalTemperatureC: 5,
          withoutOrderReason: 'Cenário sintético',
          items: [
            {
              productId,
              commercialUnit: 'dose',
              quantity: doses,
              costs: { product: `${String(doses * 10)}.00` },
              confirmShortExpiry: true,
              lots,
            },
          ],
        },
        chave(),
      ),
      201,
    );
  };
  const lotIdOf = async (unitId: string, lotNumber: string) => {
    const page = StockBalancePageSchema.parse((await admin.get(`/stock/balances?unitId=${unitId}`)).body);
    return page.items.find((b) => b.lot.lotNumber === lotNumber)!.lot.id;
  };
  const vaccinator = async (unitIds: string[]) => {
    const roles = await systemRoleIds(owner, net.tenantId);
    return (
      await createUser(
        t,
        admin,
        { memberships: unitIds.map((unitId) => ({ roleId: roles.vaccinator, unitId })) },
        { login: true },
      )
    ).browser!;
  };
  const movementCount = () => inTenant(owner, net.tenantId, (tx) => tx.stockMovement.count());
  /** 40 doses na MCZ (vencendo em 1 ano), 2 perdidas; 20 doses na REC vencendo em 20 dias. */
  const scenario = async () => {
    await receive(mcz, 2001, 40, 'I');
    await receive(rec, 2002, 20, 'P', 20);
    const res = await admin.post(
      '/stock/losses',
      { unitId: mcz, lotId: await lotIdOf(mcz, 'I1'), doses: 2, reason: 'broken' },
      chave(),
    );
    expectStatus(res, 201);
  };

  describe('gráficos (seção 44)', () => {
    it('entradas e saídas, valor e custo médio no fim do mês, preço de aquisição e previsão marcada como estimativa', async () => {
      await scenario();
      const month = thisMonth();

      const one = StockInsightsSchema.parse((await admin.get(`/stock/insights?unitId=${mcz}&months=6`)).body);
      expect(one.units.map((u) => u.id)).toEqual([mcz]);
      expect(one.consolidated).toBe(false);
      expect(one.financial).toBe(true);
      expect(one.monthKeys).toHaveLength(6);
      expect(one.monthKeys.at(-1)).toBe(month);
      expect(one.flows.at(-1)).toEqual({ month, entries: 40, outflows: 2, byKind: { entry: 40, loss: -2 } });
      expect(one.flows.slice(0, -1).every((f) => f.entries === 0 && f.outflows === 0)).toBe(true);
      expect(one.stock.at(-1)).toEqual({
        month,
        doses: 38,
        value: '380.00',
        averageCost: '10.0000',
        dosesWithoutCost: 0,
      });
      expect(one.stock[0]).toMatchObject({ doses: 0, value: '0.00', averageCost: null });
      expect(one.acquisition.at(-1)).toEqual({ month, receipts: 1, doses: 40, averageCostPerDose: '10.0000' });
      expect(one.forecast.horizonDays).toBe(30);
      expect(one.forecast.method).toMatch(/^Estimativa, não número certo\./);
      expect(one.notes).not.toContain(
        'Com mais de uma unidade, as transferências entre elas aparecem nas entradas e nas saídas.',
      );

      // Todas as unidades: as duas somadas; a nota das transferências entre unidades.
      const all = StockInsightsSchema.parse((await admin.get('/stock/insights')).body);
      expect(all.consolidated).toBe(true);
      expect(all.monthKeys).toHaveLength(12);
      expect(all.stock.at(-1)).toMatchObject({ doses: 58, value: '580.00' });
      expect(all.flows.at(-1)).toMatchObject({ entries: 60, outflows: 2 });
      expect(all.notes).toContain(
        'Com mais de uma unidade, as transferências entre elas aparecem nas entradas e nas saídas.',
      );

      // Uma vacina só (a outra vacina, sem movimento, zera tudo).
      const other = (
        (await admin.post('/vaccines', { name: 'Febre amarela', route: 'subcutaneous' }, chave())).body as {
          id: string;
        }
      ).id;
      const filtered = StockInsightsSchema.parse((await admin.get(`/stock/insights?vaccineId=${other}`)).body);
      expect(filtered.vaccine).toEqual({ id: other, name: 'Febre amarela' });
      expect(filtered.stock.at(-1)).toMatchObject({ doses: 0 });
      expect(filtered.forecast.rows).toEqual([]);

      expectProblem(await admin.get('/stock/insights?months=7'), 400, 'validation_failed');
      expectProblem(
        await admin.get('/stock/insights?vaccineId=00000000-0000-7000-8000-000000000000'),
        400,
        'validation_failed',
      );
    });

    it('sem stock.costs.read: as doses aparecem, valor, custo médio e preço de aquisição não', async () => {
      await scenario();
      const nav = await vaccinator([mcz]);
      const res = await nav.get(`/stock/insights?unitId=${mcz}`, { headers: { 'X-Unit-Id': mcz } });
      const data = StockInsightsSchema.parse(res.body);
      expect(data.financial).toBe(false);
      expect(data.stock.at(-1)).toMatchObject({ doses: 38, value: null, averageCost: null });
      expect(data.acquisition.at(-1)).toMatchObject({ receipts: 1, doses: 40, averageCostPerDose: null });
      expect(data.notes).toContain(
        'Valores de custo só aparecem para quem vê os custos de todas as unidades da consulta.',
      );
      // A unidade em que a pessoa não lê o estoque é recusada.
      expectProblem(
        await nav.get(`/stock/insights?unitId=${rec}`, { headers: { 'X-Unit-Id': mcz } }),
        400,
        'validation_failed',
      );
    });
  });

  describe('assistente sem IA (seção 45)', () => {
    it('cada pergunta da lista responde com a fonte, o período, a unidade e a tela de origem, sem mexer no estoque', async () => {
      await scenario();
      const before = await movementCount();
      for (const q of STOCK_ASSISTANT_QUESTIONS) {
        const res = await admin.get(`/stock/assistant/${q}`);
        expectStatus(res, 200);
        const a = StockAssistantAnswerSchema.parse(res.body);
        expect(a).toMatchObject({
          question: q,
          label: STOCK_ASSISTANT_CATALOG[q].label,
          source: STOCK_ASSISTANT_CATALOG[q].source,
          href: STOCK_ASSISTANT_CATALOG[q].href,
        });
        expect(a.answer.length).toBeGreaterThan(10);
        expect(a.period.label.length).toBeGreaterThan(5);
        expect(a.units.length).toBeGreaterThan(0);
        expect(a.rows.length).toBeLessThanOrEqual(STOCK_ASSISTANT_MAX_ROWS);
        for (const row of a.rows) expect(Object.keys(row).sort()).toEqual(a.columns.map((c) => c.key).sort());
      }
      // Só informa: nenhuma resposta movimenta o estoque.
      expect(await movementCount()).toBe(before);
      expectProblem(await admin.get('/stock/assistant/compre_tudo'), 400, 'validation_failed');
    });

    it('vencimentos: os lotes da REC em 20 dias, o valor em risco pelo custo do lote e o investido em estoque', async () => {
      await scenario();
      const near = StockAssistantAnswerSchema.parse(
        (await admin.get(`/stock/assistant/near_expiry?unitId=${rec}`)).body,
      );
      expect(near.units.map((u) => u.id)).toEqual([rec]);
      expect(near.answer).toBe('2 lotes vencem nos próximos 30 dias, com 20 doses no físico.');
      expect(near.rows.map((r) => r.lot)).toEqual(['P1', 'P2']);
      expect(near.rows[0]).toMatchObject({ onHand: 10, free: 10, expiresOn: isoDay(20) });

      // Sem saída nenhuma, tudo o que vence em 20 dias fica em risco: 20 doses × R$ 10,00.
      const loss = StockAssistantAnswerSchema.parse(
        (await admin.get(`/stock/assistant/expiry_loss_30d?unitId=${rec}`)).body,
      );
      expect(loss.answer).toContain('20 doses podem vencer sem uso');
      expect(loss.answer).toContain('R$ 200,00');
      expect(loss.method).toMatch(/^Estimativa, não número certo/);
      expect(loss.rows.map((r) => r.value)).toEqual(['100.00', '100.00']);

      const invested = StockAssistantAnswerSchema.parse((await admin.get('/stock/assistant/stock_investment')).body);
      expect(invested.answer).toBe('Há R$ 580,00 investidos em estoque, em 58 doses no físico.');
      expect(invested.columns.find((c) => c.key === 'value')).toMatchObject({ type: 'money', cost: true });
    });

    it('inatividade acima de 60 dias mantém o limite configurável em outra pergunta', async () => {
      await receive(rec, 1, 10, 'INATIVA');
      const answer = StockAssistantAnswerSchema.parse(
        (await admin.get(`/stock/assistant/idle_over_60d?unitId=${rec}`)).body,
      );
      expect(answer.rows).toEqual([]);
      expect(answer.method).toContain('mais de 60 dias');
      // Avança a data de referência só na leitura do razão. Sessões e movimentos gravados continuam intactos.
      await inTenant(owner, net.tenantId, async (tx) => {
        const { recordedAt } = await tx.stockMovement.findFirstOrThrow({
          where: { unitId: rec },
          select: { recordedAt: true },
        });
        const at = (days: number) => new Date(recordedAt.getTime() + days * DAY);
        expect(await noMovementRows(tx, [rec], at(60), 61)).toEqual([]);
        expect(await noMovementRows(tx, [rec], at(61), 61)).toMatchObject([{ idleDays: 61, onHand: 10 }]);
      });
    });
    it('o aviso inclui hoje e o 30º dia sem atingir o 31º', async () => {
      await receive(rec, 1, 10, 'HOJE', 0);
      await receive(rec, 2, 10, 'LIMITE', 30);
      await receive(rec, 3, 10, 'FORA', 31);
      const answer = StockAssistantAnswerSchema.parse(
        (await admin.get(`/stock/assistant/near_expiry?unitId=${rec}`)).body,
      );
      expect(answer.rows.map((r) => r.lot)).toEqual(['HOJE1', 'LIMITE1']);
    });
    it('custo só com stock.costs.read: a pergunta de custo é recusada, a de doses responde', async () => {
      await scenario();
      const nav = await vaccinator([mcz]);
      const headers = { headers: { 'X-Unit-Id': mcz } };
      expectProblem(await nav.get('/stock/assistant/stock_investment', headers), 403, 'access.forbidden');
      expectProblem(await nav.get(`/stock/assistant/top_margin?unitId=${mcz}`, headers), 403, 'access.forbidden');
      const near = StockAssistantAnswerSchema.parse((await nav.get('/stock/assistant/near_expiry', headers)).body);
      // Só a unidade em que a pessoa lê o estoque: os lotes da REC não aparecem.
      expect(near.units.map((u) => u.id)).toEqual([mcz]);
      expect(near.rows).toEqual([]);
    });
  });
});
