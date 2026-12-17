import {
  addDays,
  ApplicationOptionsSchema,
  DoseEntitlementPageSchema,
  instantOf,
  localDateTimeOf,
  nfeAccessKeyCheckDigit,
  SaleOtherUnitListSchema,
  SaleSchema,
  SessionContextSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { createUser, expectNoInternalFields, systemRoleIds } from '../support/admin.js';
import { diaAberto } from '../support/appointments.js';
import { semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const DIA = 24 * 60 * 60 * 1000;

/**
 * M10b (decisões M10-2 e M10-3 do proprietário): a dose avulsa paga é agendada e aplicada em qualquer unidade do mesmo
 * CNPJ da venda, e o caixa de outra unidade do mesmo CNPJ recebe o saldo. MCZ-01 e REC-01 são do mesmo CNPJ; SSA-01,
 * de outro (sl_*_test).
 */
describe('Multiunidade: dose avulsa e pagamento em outra unidade do mesmo CNPJ', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let mcz: string;
  let rec: string;
  let ssa: string;
  let familia: Familia;
  let sup: Suprimentos;

  const entrar = async (quem: 'admin' | 'gerente') => {
    const nav = new TestBrowser(t);
    await signIn(
      nav,
      t.clock,
      quem === 'admin'
        ? { email: net.admin.email, password: net.admin.temporaryPassword, newPassword: PASSWORDS.adminNew }
        : { email: net.manager.email, password: net.manager.password },
    );
    return nav;
  };
  const na = (unidade = mcz) => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
  const unidadesDoAdmin = async () => SessionContextSchema.parse((await admin.get('/me')).body).units;

  /** Venda de 1 dose avulsa para o filho na MCZ, confirmada; paga em dinheiro no caixa do administrador se `paga`. */
  const venda = async (paga: boolean) => {
    const res = await admin.post(
      '/sales',
      {
        unitId: mcz,
        payerPersonId: familia.maeId,
        items: [
          {
            itemKind: 'vaccine',
            itemId: sup.vacinaId,
            beneficiaryPersonId: familia.filhoId,
            quantity: 1,
            intent: 'scheduled',
          },
        ],
      },
      na(),
    );
    expectStatus(res, 201);
    const rascunho = SaleSchema.parse(res.body);
    const confirmada = SaleSchema.parse(
      (await admin.post(`/sales/${rascunho.id}/confirm`, { version: rascunho.version }, na())).body,
    );
    if (!paga) return confirmada;
    const res2 = await admin.post(
      `/sales/${rascunho.id}/payments`,
      { method: 'cash', amount: '150.00', tendered: '150.00' },
      na(),
    );
    expectStatus(res2, 201);
    return SaleSchema.parse(res2.body);
  };
  const doseDa = async (saleId: string) =>
    DoseEntitlementPageSchema.parse((await admin.get(`/dose-entitlements?unitId=${mcz}&saleId=${saleId}`, na())).body)
      .items[0]!;
  const grade = async (unidade: string) =>
    expectStatus(
      await admin.put(
        `/appointment-schedules/${unidade}`,
        {
          version: 0,
          slotMinutes: 30,
          capacityPerSlot: 5,
          minNoticeMinutes: 0,
          maxAdvanceDays: 90,
          hours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: '08:00', end: '18:00' })),
        },
        { headers: { 'X-Unit-Id': unidade } },
      ),
      200,
    );
  const agendar = async (unidade: string, entitlementId: string) => {
    const unit = (await unidadesDoAdmin()).find((u) => u.id === unidade)!;
    const dia = diaAberto(addDays(localDateTimeOf(t.clock.now(), unit.timezone).date, 3), unit);
    const startsAt = instantOf(dia, '09:00', unit.timezone).toISOString();
    return admin.post(
      '/appointments',
      { unitId: unidade, patientId: familia.filhoId, startsAt, items: [{ entitlementId }] },
      na(unidade),
    );
  };
  const opcoes = (unidade: string, id: string) =>
    gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${id}`, na(unidade));
  /** Recebimento de 5 doses de um lote da vacina dos suprimentos na REC-01. */
  const estoqueNaRec = async () => {
    const cnpj = (await unidadesDoAdmin()).find((u) => u.id === rec)!.legalEntityCnpj;
    const first43 = `272611${sup.fornecedorCnpj}55001${String(904).padStart(9, '0')}112345678`;
    const dia = (n: number) => new Date(t.clock.now().getTime() + n * DIA).toISOString().slice(0, 10);
    expectStatus(
      await admin.post(
        '/stock/receipts',
        {
          unitId: rec,
          supplierId: sup.fornecedorId,
          invoice: {
            accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
            number: 904,
            series: 1,
            issuedOn: dia(-1),
            issuerCnpj: sup.fornecedorCnpj,
            recipientCnpj: cnpj,
            total: '5.00',
          },
          arrivalTemperatureC: 5,
          withoutOrderReason: 'Estoque da REC no teste do M10b',
          items: [
            {
              productId: sup.apresentacaoId,
              commercialUnit: 'dose',
              quantity: 5,
              costs: { product: '5.00' },
              lots: [{ lotNumber: 'LREC10', expiresOn: dia(365), doses: 5 }],
            },
          ],
        },
        na(rec),
      ),
      201,
    );
  };

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await entrar('admin');
    gerente = await entrar('gerente');
    const codigo = (code: string) => net.units.find((u) => u.code === code)!.id;
    [mcz, rec, ssa] = [codigo('MCZ-01'), codigo('REC-01'), codigo('SSA-01')];
    const cnpj = (await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: mcz } })))
      .legalEntityId;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
    // Preço avulso de R$ 150 da vacina dos suprimentos e o caixa aberto do administrador na MCZ.
    await semearComercial(admin, 'A', mcz, cnpj, sup.vacinaId, familia);
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses]);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('M10-2: a dose avulsa vendida na MCZ é agendada e aplicada na REC; na SSA (outro CNPJ), não', async () => {
    const paga = await venda(true);
    const dose = await doseDa(paga.id);
    // A REC vê a dose da pessoa (mesmo saldo).
    const naRec = DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${rec}&personId=${familia.filhoId}`, na(rec))).body,
    );
    expect(naRec.items.map((d) => d.id)).toContain(dose.id);
    const naSsa = DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${ssa}&personId=${familia.filhoId}`, na(ssa))).body,
    );
    expect(naSsa.items.map((d) => d.id)).not.toContain(dose.id);

    await grade(rec);
    await grade(ssa);
    expectProblem(await agendar(ssa, dose.id), 409, 'dose.other_entity');
    expectStatus(await agendar(rec, dose.id), 201);

    // O gerente não tem a SSA; o administrador da rede tem, e a dose é recusada pelo CNPJ.
    expectProblem(
      await admin.get(`/applications/options?unitId=${ssa}&entitlementId=${dose.id}`, na(ssa)),
      409,
      'dose.other_entity',
    );
    await estoqueNaRec();
    const o = ApplicationOptionsSchema.parse((await opcoes(rec, dose.id)).body);
    const aplicada = await gerente.post(
      '/applications',
      {
        unitId: rec,
        entitlementId: dose.id,
        lotId: o.lots[0]!.lotId,
        dose: 'D1',
        route: 'intramuscular',
        site: 'left_vastus_lateralis',
        screeningVersion: o.screening.version,
        screening: o.screening.questions.map((q) => ({
          questionId: q.id,
          answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
        })),
        guardianId: familia.maeId,
      },
      na(rec),
    );
    expectStatus(aplicada, 201);
    // A venda continua da MCZ; a aplicação e o lote são da REC.
    const gravada = await inTenant(owner, net.tenantId, (tx) =>
      tx.doseEntitlement.findUniqueOrThrow({
        where: { id: dose.id },
        select: { soldUnitId: true, applicationUnitId: true, status: true },
      }),
    );
    expect(gravada).toEqual({ soldUnitId: mcz, applicationUnitId: rec, status: 'applied' });
  });

  it('(0.37.0) a dose pelo entitlementId: na unidade, utilizável em outra do mesmo CNPJ, vazia fora dela, recusada sem permissão ou fora do alcance', async () => {
    const paga = await venda(true);
    const dose = await doseDa(paga.id);
    const papeis = await systemRoleIds(owner, net.tenantId);
    const aplicadorRec = (
      await createUser(t, admin, { memberships: [{ roleId: papeis.vaccinator, unitId: rec }] }, { login: true })
    ).browser!;
    const pagina = async (nav: TestBrowser, unidade: string, filtros = '') => {
      const res = await nav.get(`/dose-entitlements?unitId=${unidade}&entitlementId=${dose.id}${filtros}`, {
        headers: { 'X-Unit-Id': unidade },
      });
      expectStatus(res, 200);
      return DoseEntitlementPageSchema.parse(res.body);
    };

    // Vendida na MCZ: a MCZ a vê, só ela.
    expect((await pagina(admin, mcz)).items.map((d) => d.id)).toEqual([dose.id]);
    // Na REC (mesmo CNPJ, M10-2): o Aplicador da REC a acha pela dose, sem a pessoa e sem ver a venda.
    const naRec = await pagina(aplicadorRec, rec);
    expect(naRec).toEqual({ items: [expect.objectContaining({ id: dose.id, soldUnitId: mcz })], nextCursor: null });
    // Quem aplica não vê a venda: nem o pagador nem valores na dose.
    expect(Object.keys(naRec.items[0]!).filter((k) => /payer|price|total|amount/i.test(k))).toEqual([]);
    // Os outros filtros continuam valendo.
    expect((await pagina(aplicadorRec, rec, '&status=pending')).items).toHaveLength(1);
    expect((await pagina(aplicadorRec, rec, '&status=applied')).items).toEqual([]);
    expect((await pagina(admin, rec, `&personId=${familia.maeId}`)).items).toEqual([]);
    expect((await pagina(admin, rec, `&personId=${familia.filhoId}`)).items).toHaveLength(1);
    // Na SSA (outro CNPJ, sem a chave da rede): a página vazia, sem dizer que a dose existe.
    expect(await pagina(admin, ssa)).toEqual({ items: [], nextCursor: null });
    // Dose desconhecida: vazia.
    const desconhecida = await admin.get(
      `/dose-entitlements?unitId=${rec}&entitlementId=0193a4c2-1111-7000-8000-000000000009`,
      { headers: { 'X-Unit-Id': rec } },
    );
    expect(DoseEntitlementPageSchema.parse(desconhecida.body)).toEqual({ items: [], nextCursor: null });

    // Fora do alcance: o Aplicador da REC não pede a MCZ (nem a SSA).
    for (const unidade of [mcz, ssa])
      expectProblem(
        await aplicadorRec.get(`/dose-entitlements?unitId=${unidade}&entitlementId=${dose.id}`),
        400,
        'validation_failed',
      );
    // Sem permissão (nem vendas nem aplicações na unidade): 403.
    const papel = await admin.post('/roles', {
      name: 'Só o estoque da unidade',
      scope: 'unit',
      permissions: ['stock.read'],
    });
    expectStatus(papel, 201);
    const estoquista = (
      await createUser(
        t,
        admin,
        { memberships: [{ roleId: (papel.body as { id: string }).id, unitId: rec }] },
        { login: true },
      )
    ).browser!;
    expectProblem(
      await estoquista.get(`/dose-entitlements?unitId=${rec}&entitlementId=${dose.id}`),
      403,
      'access.forbidden',
    );
    expectNoInternalFields([...aplicadorRec.responses, ...estoquista.responses]);
  });

  it('M10-3: o caixa da REC acha a venda da MCZ pelo número e recebe o saldo na própria sessão', async () => {
    const aberta = await venda(false);
    const roles = await systemRoleIds(owner, net.tenantId);
    const caixaRec = (
      await createUser(t, admin, { memberships: [{ roleId: roles.cashier, unitId: rec }] }, { login: true })
    ).browser!;
    const registro = await admin.post(
      '/finance/accounts',
      { kind: 'cash_register', name: 'Caixa REC', unitId: rec },
      chave(),
    );
    expectStatus(registro, 201);
    const sessao = await caixaRec.post(
      '/cash/sessions',
      { unitId: rec, registerId: (registro.body as { id: string }).id, countedAmount: '0.00' },
      na(rec),
    );
    expectStatus(sessao, 201);

    // Sem a venda completa: o caixa da REC não lê as vendas da MCZ.
    expectProblem(
      await caixaRec.get(`/sales/${aberta.id}`, { headers: { 'X-Unit-Id': rec } }),
      404,
      'resource.not_found',
    );
    const achadas = SaleOtherUnitListSchema.parse(
      (
        await caixaRec.get(
          `/sales/other-units?unitId=${rec}&number=${String(aberta.number)}&personId=${familia.maeId}`,
          {
            headers: { 'X-Unit-Id': rec },
          },
        )
      ).body,
    );
    expect(achadas.items).toHaveLength(1);
    expect(achadas.items[0]).toMatchObject({ id: aberta.id, total: '150.00', paid: '0.00', openBalance: '150.00' });
    expect(achadas.items[0]!.unit.id).toBe(mcz);
    t.env.SALES_DESK_UNITS = rec;
    const privateSearch = await caixaRec.post(
      '/sales-desk/counter',
      { unitId: rec, number: aberta.number, personId: familia.maeId },
      na(rec),
    );
    expectStatus(privateSearch, 200);
    expect(SaleOtherUnitListSchema.parse(privateSearch.body)).toEqual(achadas);
    expect(achadas.items[0]!.version).toBe(aberta.version);
    t.env.SALES_DESK_UNITS = '';

    const paga = await caixaRec.post(
      `/sales/${aberta.id}/payments`,
      { method: 'cash', amount: '100.00', tendered: '100.00' },
      na(rec),
    );
    expectStatus(paga, 201);
    const pagamento = await inTenant(owner, net.tenantId, (tx) =>
      tx.salePayment.findFirstOrThrow({
        where: { saleId: aberta.id },
        select: { id: true, unitId: true, sessionId: true, receiptNumber: true },
      }),
    );
    expect(pagamento).toMatchObject({ unitId: rec, sessionId: (sessao.body as { id: string }).id, receiptNumber: 1 });

    // O recibo é impresso no caixa da REC, com o nome da REC.
    const recibo = await caixaRec.post(`/sales/${aberta.id}/receipts/${pagamento.id}/print`, {}, na(rec));
    expectStatus(recibo, 200);
    expect((recibo.body as { unit: { name: string } }).unit.name).toBe(net.units.find((u) => u.id === rec)!.name);

    // A leitura e o pagamento ficam na auditoria com a unidade da venda.
    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { action: { in: ['sale.viewed_from_other_unit', 'sale.payment_received'] }, unitId: rec },
        select: { action: true, changes: true },
      }),
    );
    expect(eventos.map((e) => e.action).sort()).toEqual([
      'sale.payment_received',
      'sale.viewed_from_other_unit',
      'sale.viewed_from_other_unit',
    ]);
    expect(eventos.every((e) => (e.changes as { saleUnitId?: string }).saleUnitId === mcz)).toBe(true);
  });

  it('M10-3: outro CNPJ não recebe a venda, e a busca não acha venda de outro CNPJ', async () => {
    const aberta = await venda(false);
    expectProblem(
      await admin.post(`/sales/${aberta.id}/payments`, { method: 'cash', amount: '10.00', tendered: '10.00' }, na(ssa)),
      422,
      'sale.unit_mismatch',
    );
    const achadas = SaleOtherUnitListSchema.parse(
      (
        await admin.get(`/sales/other-units?unitId=${ssa}&number=${String(aberta.number)}&personId=${familia.maeId}`, {
          headers: { 'X-Unit-Id': ssa },
        })
      ).body,
    );
    expect(achadas.items).toEqual([]);
  });
});
