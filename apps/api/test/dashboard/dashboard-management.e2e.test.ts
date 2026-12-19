import {
  addDays,
  DashboardBreakdownSchema,
  DashboardManagementSchema,
  instantOf,
  StockAlertListSchema,
  StockSummaryListSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, signInAdmin, signInWith, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { agendaDe, GRADE, naUnidade, soUnidade } from '../appointments/support.js';
import { diaAberto } from '../support/appointments.js';
import { type Comercial, semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const dia = (d: Date, delta: number) => new Date(d.getTime() + delta * 86_400_000).toISOString().slice(0, 10);
const centavos = (v: string | null) => Math.round(Number(v ?? '0') * 100);

/**
 * C-24 (0.29.0, decisões 38 a 40): o painel gerencial soma a competência sem pessoa; o detalhamento fecha com o total;
 * sem unidade, as unidades em que a pessoa tem a permissão; o Gerente só nas dele; Recepção e Auditor sem acesso.
 */
describe('painel gerencial (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unidade: string;
  let familia: Familia;
  let sup: Suprimentos;
  let com: Comercial;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    unidade = net.manager.unitIds[0]!;
    const legalEntityId = (
      await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } }))
    ).legalEntityId;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    com = await semearComercial(admin, 'A', unidade, legalEntityId, sup.vacinaId, familia);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('indicadores da competência conferidos pelo banco, detalhamento que fecha com o total e sem pessoa', async () => {
    const hoje = t.clock.now();
    const periodo = `from=${dia(hoje, -200)}&to=${dia(hoje, 100)}`;
    const res = await admin.get(`/dashboard/management?${periodo}&groupBy=month&compare=last_year`);
    expectStatus(res, 200);
    const painel = DashboardManagementSchema.parse(res.body);
    const valor = (key: string) => painel.indicators.find((i) => i.key === key)!;
    expect(painel.indicators).toHaveLength(12);
    expect(painel.comparedPeriod.from).toBe(
      `${String(Number(dia(hoje, -200).slice(0, 4)) - 1)}${dia(hoje, -200).slice(4)}`,
    );

    // A receita (ADR-0055): o razão das doses aplicadas e dos serviços, as receitas extras não estornadas e as do
    // Financeiro. O total vendido fica à parte, pelo valor vigente das vendas confirmadas.
    const banco = await inTenant(owner, net.tenantId, async (tx) => {
      const vendas = await tx.sale.findMany({
        where: { status: { not: 'cancelled' }, confirmedAt: { not: null } },
        select: { total: true, customerKind: true },
      });
      const receitas = await tx.cashIncome.findMany({ select: { id: true, amount: true } });
      const estornadas = new Set(
        (await tx.cashReversalRequest.findMany({ where: { status: 'approved' }, select: { incomeId: true } })).map(
          (r) => r.incomeId,
        ),
      );
      const titulos = await tx.financeTitle.findMany({
        where: { direction: 'receivable', origin: 'manual', status: { not: 'cancelled' } },
        select: { amount: true },
      });
      const direitos = await tx.doseEntitlement.count({ where: { cancelledAt: null } });
      const soma = (xs: { toString(): string }[]) => xs.reduce<number>((acc, x) => acc + centavos(x.toString()), 0);
      const razao = await tx.saleRevenueEntry.findMany({ select: { amount: true } });
      const [saldo] = await tx.$queryRaw<{ v: string | null }[]>`
        SELECT sum(b.net) FILTER (WHERE b.net > 0)::text AS v
          FROM (SELECT sum(received - returned - recognized) AS net FROM sale_customer_events GROUP BY sale_id) b`;
      return {
        vendido: soma(vendas.map((v) => v.total)),
        adiantado: centavos(saldo?.v ?? null),
        receita:
          soma(razao.map((r) => r.amount)) +
          soma(receitas.filter((r) => !estornadas.has(r.id)).map((r) => r.amount)) +
          soma(titulos.map((x) => x.amount)),
        vendas: vendas.length,
        direitos,
      };
    });
    expect(centavos(valor('net_revenue').current)).toBe(banco.receita);
    expect(centavos(valor('sales_total').current)).toBe(banco.vendido);
    expect(centavos(valor('customer_advances').current)).toBe(banco.adiantado);
    expect(Number(valor('sales_count').current)).toBe(banco.vendas);
    expect(Number(valor('doses_sold').current)).toBe(banco.direitos);
    // O resultado é a receita menos o custo e as despesas; a margem, o resultado sobre a receita.
    expect(centavos(valor('result').current)).toBe(
      centavos(valor('net_revenue').current) -
        centavos(valor('vaccine_cost').current) -
        centavos(valor('expenses').current),
    );
    expect(painel.series.map((s) => s.key)).toEqual([
      'net_revenue',
      'vaccine_cost',
      'expenses',
      'result',
      'doses_sold',
      'doses_applied',
    ]);
    const serie = painel.series.find((s) => s.key === 'net_revenue')!;
    expect(serie.points.reduce((acc, p) => acc + centavos(p.value), 0)).toBe(banco.receita);

    // O detalhamento fecha com o total do indicador, em cada dimensão.
    for (const [indicator, dimension] of [
      ['net_revenue', 'unit'],
      ['net_revenue', 'vaccine'],
      ['sales_total', 'unit'],
      ['sales_total', 'payment_method'],
      ['customer_advances', 'unit'],
      ['net_revenue', 'day'],
      ['expenses', 'category'],
      ['doses_sold', 'vaccine'],
    ] as const) {
      const det = await admin.get(
        `/dashboard/management/breakdown?${periodo}&indicator=${indicator}&dimension=${dimension}`,
      );
      expectStatus(det, 200);
      const quebra = DashboardBreakdownSchema.parse(det.body);
      expect(quebra.total).toBe(valor(indicator).current);
      expect(quebra.rows.reduce((acc, r) => acc + centavos(r.value), 0)).toBe(centavos(quebra.total));
    }
    expectProblem(
      await admin.get(`/dashboard/management/breakdown?${periodo}&indicator=net_revenue&dimension=payment_method`),
      400,
      'validation_failed',
    );
    expectProblem(
      await admin.get(`/dashboard/management?from=${dia(hoje, -500)}&to=${dia(hoje, 0)}`),
      400,
      'validation_failed',
    );

    // Nenhuma pessoa nas respostas do painel.
    const json = JSON.stringify(
      admin.responses.filter((r) => r.route.includes('/dashboard/')).map((r) => r.res.body as unknown),
    );
    expect(json).not.toContain(familia.nomeMae);
    expect(json).not.toContain(familia.maeCpf);
  });

  it('a rede para o Administrador e o Financeiro; o Gerente só nas unidades dele; Recepção e Auditor sem acesso', async () => {
    const hoje = t.clock.now();
    const periodo = `from=${dia(hoje, -30)}&to=${dia(hoje, 0)}`;
    const roles = await systemRoleIds(owner, net.tenantId);
    const financeiro = (
      await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true })
    ).browser!;
    expectStatus(await financeiro.get(`/dashboard/management?${periodo}`), 200);

    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    const naUnidade = { headers: { 'X-Unit-Id': unidade } };
    // Sem unidade, o consolidado das unidades do vínculo; a unidade de fora do vínculo é recusada.
    expectStatus(await gerente.get(`/dashboard/management?${periodo}`, naUnidade), 200);
    const fora = net.units.map((u) => u.id).find((id) => !net.manager.unitIds.includes(id))!;
    expect(
      expectProblem(
        await gerente.get(`/dashboard/management?${periodo}&unitId=${fora}`, naUnidade),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('unitId');
    expectStatus(await gerente.get(`/dashboard/management?${periodo}&unitId=${unidade}`, naUnidade), 200);

    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    expectProblem(
      await recepcao.get(`/dashboard/management?${periodo}&unitId=${unidade}`, naUnidade),
      403,
      'access.forbidden',
    );
    const auditor = (
      await createUser(t, admin, { memberships: [{ roleId: roles.auditor, unitId: null }] }, { login: true })
    ).browser!;
    expectProblem(await auditor.get(`/dashboard/management?${periodo}`), 403, 'access.forbidden');
  });

  it('(ADR-0045, erro 5) "abaixo do mínimo" é a regra dos alertas e do resumo: a dose reservada não conta', async () => {
    // Uma dose do lote reservada pela agenda.
    expectStatus(await admin.put(`/appointment-schedules/${unidade}`, GRADE, soUnidade(unidade)), 200);
    const unit = await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } }));
    const ag = agendaDe(t.clock, unit.timezone);
    expectStatus(
      await admin.post(
        '/appointments',
        {
          unitId: unidade,
          patientId: familia.filhoId,
          startsAt: instantOf(diaAberto(addDays(ag.hoje(), 3), unit), '10:00', ag.tz).toISOString(),
          items: [{ entitlementId: com.direitoId }],
        },
        naUnidade(unidade),
      ),
      201,
    );
    const resumo = async () =>
      StockSummaryListSchema.parse(
        (await admin.get(`/stock/summary?unitId=${unidade}`, soUnidade(unidade))).body,
      ).items.find((i) => i.vaccineId === sup.vacinaId)!;
    const antes = await resumo();
    expect(antes.reserved).toBe(1);
    const hoje = t.clock.now();
    const periodo = `from=${dia(hoje, -30)}&to=${dia(hoje, 0)}&groupBy=month&compare=last_year`;
    // Mínimo igual ao físico sem o bloqueado: o painel antigo contava a dose reservada e não via a falta.
    for (const [minimo, abaixo] of [
      [antes.available + antes.reserved, 1],
      [antes.available, 0],
    ] as const) {
      expectStatus(
        await admin.put('/stock/minimums', {
          unitId: unidade,
          minimums: [{ vaccineId: sup.vacinaId, minDoses: minimo }],
        }),
        200,
      );
      const painel = DashboardManagementSchema.parse(
        (await admin.get(`/dashboard/management?unitId=${unidade}&${periodo}`)).body,
      );
      const alertas = StockAlertListSchema.parse(
        (await admin.get(`/stock/alerts?unitId=${unidade}`, soUnidade(unidade))).body,
      );
      expect(painel.stock.belowMinimum).toBe(abaixo);
      expect(alertas.items.filter((a) => a.kind === 'below_minimum')).toHaveLength(abaixo);
      expect((await resumo()).belowMinimum).toBe(abaixo === 1);
    }
  });
});
