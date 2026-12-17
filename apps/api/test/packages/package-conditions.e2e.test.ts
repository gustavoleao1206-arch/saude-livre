import {
  addDays,
  ApplicationOptionsSchema,
  type DoseEntitlement,
  DoseEntitlementPageSchema,
  effectiveDiscountPercent,
  instantOf,
  localDateTimeOf,
  nfeAccessKeyCheckDigit,
  packageUsableUntil,
  SaleSchema,
  SalesAlertListSchema,
  PackageOfferBookSchema,
  VaccinePackageDetailSchema,
  VaccinePackagePricingSchema,
  VaccineSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInWith } from '../support/admin.js';
import { semearComercial } from '../support/commerce.js';
import { diaAberto } from '../support/appointments.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const DIA = 24 * 60 * 60 * 1000;

/**
 * M09 Pacotes, C-25 (pedido de 28/11/2026; Q1 e Q2): as condições do modelo gravadas na versão (prazo de uso e unidades
 * autorizadas), duplicar, o resumo comercial, o prazo de cada dose e o uso entre unidades do mesmo CNPJ (sl_test).
 */
describe('Pacotes: condições, prazo de uso e uso entre unidades (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  /** Segredos do MFA cadastrado no 1º login, para entrar de novo depois de avançar o relógio. */
  let segredo: { admin?: string; gerente?: string };
  const entrar = async (quem: 'admin' | 'gerente', primeira: boolean) => {
    const nav = new TestBrowser(t);
    const credenciais =
      quem === 'admin'
        ? primeira
          ? { email: net.admin.email, password: net.admin.temporaryPassword, newPassword: PASSWORDS.adminNew }
          : { email: net.admin.email, password: PASSWORDS.adminNew }
        : { email: net.manager.email, password: net.manager.password };
    const r = await signIn(nav, t.clock, { ...credenciais, secret: segredo[quem] });
    segredo[quem] = r.secret;
    return nav;
  };
  /** MCZ-01 e REC-01 são do mesmo CNPJ; SSA-01 e FOR-01, de outro. */
  let mcz: string;
  let rec: string;
  let ssa: string;
  let fortaleza: string;
  let familia: Familia;
  let sup: Suprimentos;
  let hpv: string;
  let pacote: string;

  const na = (unidade = mcz) => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
  const unidadesDoAdmin = async () =>
    (
      (await admin.get('/me')).body as {
        units: { id: string; timezone: string; legalEntityCnpj: string; uf: string; city: string }[];
      }
    ).units;
  const hojeEm = async (unidade: string) =>
    localDateTimeOf(t.clock.now(), (await unidadesDoAdmin()).find((u) => u.id === unidade)!.timezone).date;
  const ITENS = () => [
    { vaccineId: sup.vacinaId, doses: 2, intervalDays: 30 },
    { vaccineId: hpv, doses: 1 },
  ];
  /** Nova versão do pacote com a mesma composição e outras condições. */
  const condicoes = async (corpo: { usageMonths?: number | null; unitIds?: string[] }, id = pacote) => {
    const atual = VaccinePackageDetailSchema.parse((await admin.get(`/vaccine-packages/${id}`)).body);
    return admin.post(`/vaccine-packages/${id}/versions`, { version: atual.version, items: ITENS(), ...corpo });
  };
  /** Venda do pacote para o filho na MCZ, confirmada e paga em dinheiro no caixa do administrador. */
  const vendaPaga = async () => {
    const res = await admin.post(
      '/sales',
      {
        unitId: mcz,
        payerPersonId: familia.maeId,
        items: [{ itemKind: 'package', itemId: pacote, beneficiaryPersonId: familia.filhoId, quantity: 1 }],
      },
      na(),
    );
    expectStatus(res, 201);
    const rascunho = SaleSchema.parse(res.body);
    expectStatus(await admin.post(`/sales/${rascunho.id}/confirm`, { version: rascunho.version }, na()), 200);
    const paga = await admin.post(
      `/sales/${rascunho.id}/payments`,
      { method: 'cash', amount: '333.33', tendered: '333.33' },
      na(),
    );
    expectStatus(paga, 201);
    return SaleSchema.parse(paga.body);
  };
  const ordenar = (items: DoseEntitlement[]) =>
    items.sort((a, b) => a.package!.position - b.package!.position || a.doseIndex - b.doseIndex);
  const doses = async (saleId: string) =>
    ordenar(
      DoseEntitlementPageSchema.parse((await admin.get(`/dose-entitlements?unitId=${mcz}&saleId=${saleId}`, na())).body)
        .items,
    );
  /** As doses do pacote do filho como a unidade as vê (a lista com a pessoa escolhida). */
  const saldoNa = async (unidade: string, saleId: string) =>
    ordenar(
      DoseEntitlementPageSchema.parse(
        (await admin.get(`/dose-entitlements?unitId=${unidade}&personId=${familia.filhoId}`, na(unidade))).body,
      ).items.filter((x) => x.saleId === saleId),
    );
  const opcoes = (nav: TestBrowser, unidade: string, id: string) =>
    nav.get(`/applications/options?unitId=${unidade}&entitlementId=${id}`, na(unidade));
  const aplicar = async (nav: TestBrowser, unidade: string, id: string) => {
    const o = ApplicationOptionsSchema.parse((await opcoes(nav, unidade, id)).body);
    return nav.post(
      '/applications',
      {
        unitId: unidade,
        entitlementId: id,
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
      chave(),
    );
  };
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
  const horario = async (unidade: string, dias: number) => {
    const unit = (await unidadesDoAdmin()).find((u) => u.id === unidade)!;
    // (M07c) Domingo e feriado fecham a agenda: o dia aberto a partir de `dias` dias (o relógio é o real).
    const dia = diaAberto(addDays(localDateTimeOf(t.clock.now(), unit.timezone).date, dias), unit);
    return instantOf(dia, '09:00', unit.timezone).toISOString();
  };
  const agendar = async (unidade: string, entitlementId: string, dias: number) =>
    admin.post(
      '/appointments',
      {
        unitId: unidade,
        patientId: familia.filhoId,
        startsAt: await horario(unidade, dias),
        items: [{ entitlementId }],
      },
      na(unidade),
    );
  /** Recebimento de 5 doses de um lote da vacina dos suprimentos na REC-01 (mesmo fornecedor, outra nota). */
  const estoqueNaRec = async () => {
    const cnpj = (await unidadesDoAdmin()).find((u) => u.id === rec)!.legalEntityCnpj;
    const first43 = `272611${sup.fornecedorCnpj}55001${String(903).padStart(9, '0')}112345678`;
    const dia = (n: number) => new Date(t.clock.now().getTime() + n * DIA).toISOString().slice(0, 10);
    expectStatus(
      await admin.post(
        '/stock/receipts',
        {
          unitId: rec,
          supplierId: sup.fornecedorId,
          invoice: {
            accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
            number: 903,
            series: 1,
            issuedOn: dia(-1),
            issuerCnpj: sup.fornecedorCnpj,
            recipientCnpj: cnpj,
            total: '5.00',
          },
          arrivalTemperatureC: 5,
          withoutOrderReason: 'Estoque da REC no teste do pacote',
          items: [
            {
              productId: sup.apresentacaoId,
              commercialUnit: 'dose',
              quantity: 5,
              costs: { product: '5.00' },
              lots: [{ lotNumber: 'LREC1', expiresOn: dia(365), doses: 5 }],
            },
          ],
        },
        chave(),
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
    segredo = {};
    admin = await entrar('admin', true);
    gerente = await entrar('gerente', true);
    const codigo = (code: string) => net.units.find((u) => u.code === code)!.id;
    [mcz, rec, ssa, fortaleza] = [codigo('MCZ-01'), codigo('REC-01'), codigo('SSA-01'), codigo('FOR-01')];
    const cnpj = (await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: mcz } })))
      .legalEntityId;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
    // Preço avulso de R$ 150 da vacina dos suprimentos (com lote na MCZ) e o caixa aberto do administrador.
    await semearComercial(admin, 'A', mcz, cnpj, sup.vacinaId, familia);
    const v = VaccineSchema.parse((await admin.get(`/vaccines/${sup.vacinaId}`)).body);
    expectStatus(await admin.patch(`/vaccines/${sup.vacinaId}`, { version: v.version, cardGroup: 'influenza' }), 200);
    const criadaHpv = await admin.post(
      '/vaccines',
      { name: 'HPV nonavalente', route: 'intramuscular', cardGroup: 'hpv' },
      chave(),
    );
    hpv = (criadaHpv.body as { id: string }).id;
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'vaccine', itemId: hpv, unitId: null, price: '89.90' }, chave()),
      201,
    );
    const criado = await admin.post('/vaccine-packages', { name: 'Pacote 1º ano', items: ITENS() }, chave());
    expectStatus(criado, 201);
    pacote = VaccinePackageDetailSchema.parse(criado.body).id;
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'package', itemId: pacote, unitId: null, price: '333.33' }, chave()),
      201,
    );
    const termo = await admin.post('/package-terms', { body: 'Termo de adesão ao pacote de vacinação (teste).' });
    expectStatus(await admin.post(`/package-terms/${(termo.body as { id: string }).id}/publish`), 200);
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

  it('consulta a tabela da rede e restringe referências de custo e unidades no servidor', async () => {
    const path = '/vaccine-packages/offers?unitId=';
    const result = await admin.get(path + mcz, na());
    expectStatus(result, 200);
    const book = PackageOfferBookSchema.parse(result.body);
    expect(book.unitId).toBe(mcz);
    expect(book.termId).not.toBeNull();
    expect(book.packages.find((i) => i.id === pacote)).toMatchObject({ price: '333.33', source: 'network' });
    expect(book.vaccines.find((i) => i.id === hpv)).toMatchObject({
      price: '89.90',
      cost: null,
      costAt: null,
      available: 0,
    });
    const stock = book.vaccines.find((i) => i.id === sup.vacinaId)!;
    expect(stock.price).toBe('150.00');
    expect(stock.cost).toMatch(/^\d+\.\d{4}$/);
    expect(stock.available).toBeGreaterThan(0);
    const reception = await signInWith(t, net.reception.email, net.reception.password);
    const publicBook = PackageOfferBookSchema.parse((await reception.get(path + mcz, na())).body);
    expect(publicBook.vaccines.every((v) => v.cost === null && v.costAt === null)).toBe(true);
    expectProblem(await reception.get(path + rec, na()), 400, 'validation_failed');
    expectProblem(await admin.get(path + crypto.randomUUID(), na()), 400, 'validation_failed');
  });

  it('disponibilidade do catálogo acompanha o balcão após compromisso imediato e recolhimento', async () => {
    const saldo = async () => {
      const result = await admin.get('/vaccine-packages/offers?unitId=' + mcz, na());
      expectStatus(result, 200);
      return PackageOfferBookSchema.parse(result.body).vaccines.find((v) => v.id === sup.vacinaId)!.available;
    };
    const antes = await saldo();
    expect(antes).toBeGreaterThan(1);
    const criada = await admin.post(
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
            intent: 'immediate',
          },
        ],
      },
      na(),
    );
    expectStatus(criada, 201);
    const rascunho = SaleSchema.parse(criada.body);
    expectStatus(await admin.post(`/sales/${rascunho.id}/confirm`, { version: rascunho.version }, na()), 200);
    expect(await saldo()).toBe(antes - 1);
    expectStatus(
      await admin.post(
        '/stock/recalls',
        { vaccineId: sup.vacinaId, lotNumber: 'LA1', reason: 'Recolhimento no catálogo' },
        chave(),
      ),
      201,
    );
    expect(await saldo()).toBe(0);
  });

  it('condições na versão, duplicar o modelo e o resumo comercial na unidade', async () => {
    // Sem prazo e sem unidades autorizadas por padrão (P3 e só a unidade da venda).
    const inicial = VaccinePackageDetailSchema.parse((await admin.get(`/vaccine-packages/${pacote}`)).body);
    expect(inicial.current).toMatchObject({ number: 1, usageMonths: null, units: [] });

    // Unidade que não é da rede (ou não existe) é recusada no campo.
    const fora = await admin.post(
      '/vaccine-packages',
      { name: 'Pacote inválido', items: ITENS(), unitIds: [crypto.randomUUID()] },
      chave(),
    );
    expect(expectProblem(fora, 400, 'validation_failed').errors?.[0]?.path).toBe('unitIds.0');
    expectStatus(
      await admin.post('/vaccine-packages', { name: 'Pacote repetido', items: ITENS(), unitIds: [rec, rec] }, chave()),
      400,
    );
    expectStatus(
      await admin.post('/vaccine-packages', { name: 'Pacote longo', items: ITENS(), usageMonths: 121 }, chave()),
      400,
    );

    // As condições entram numa versão nova; iguais às atuais, são recusadas.
    const v2 = await condicoes({ usageMonths: 12, unitIds: [rec, ssa] });
    expectStatus(v2, 200);
    expect(VaccinePackageDetailSchema.parse(v2.body).current).toMatchObject({
      number: 2,
      usageMonths: 12,
      units: [
        { id: rec, name: 'Demo Recife - Boa Viagem' },
        { id: ssa, name: 'Demo Salvador - Pituba' },
      ],
    });
    const igual = await condicoes({ usageMonths: 12, unitIds: [ssa, rec] });
    expect(expectProblem(igual, 400, 'validation_failed').errors?.[0]?.message).toBe(
      'A composição e as condições são iguais às da versão atual',
    );

    // Duplicar: a composição e as condições da versão atual, com outro nome; o nome repetido é recusado.
    const copia = await admin.post(
      `/vaccine-packages/${pacote}/duplicate`,
      { name: 'Pacote 1º ano (Recife)' },
      chave(),
    );
    expectStatus(copia, 201);
    const dup = VaccinePackageDetailSchema.parse(copia.body);
    expect(dup.id).not.toBe(pacote);
    expect(dup).toMatchObject({ name: 'Pacote 1º ano (Recife)', status: 'active' });
    expect(dup.current).toMatchObject({ number: 1, usageMonths: 12, units: [{ id: rec }, { id: ssa }] });
    expect(dup.current.items.map((i) => [i.vaccineId, i.doses, i.intervalDays])).toEqual([
      [sup.vacinaId, 2, 30],
      [hpv, 1, null],
    ]);
    expectProblem(
      await admin.post(`/vaccine-packages/${pacote}/duplicate`, { name: 'Pacote 1º ano' }, chave()),
      409,
      'package.name_duplicate',
    );

    // Resumo comercial: avulso × doses, a soma, o preço do pacote e o desconto em reais e percentual.
    const resumo = VaccinePackagePricingSchema.parse(
      (await admin.get(`/vaccine-packages/${pacote}/pricing?unitId=${mcz}`)).body,
    );
    expect(resumo).toMatchObject({
      packageId: pacote,
      unitId: mcz,
      versionNumber: 2,
      listTotal: '389.90',
      packagePrice: '333.33',
      discount: '56.57',
      discountPercent: effectiveDiscountPercent(5657n, 38990n),
    });
    expect(resumo.items.map((i) => [i.vaccineId, i.doses, i.unitPrice, i.subtotal])).toEqual([
      [sup.vacinaId, 2, '150.00', '300.00'],
      [hpv, 1, '89.90', '89.90'],
    ]);
    // O pacote duplicado ainda não tem preço: a soma aparece, o desconto não.
    const semPreco = VaccinePackagePricingSchema.parse(
      (await admin.get(`/vaccine-packages/${dup.id}/pricing?unitId=${mcz}`)).body,
    );
    expect(semPreco).toMatchObject({ listTotal: '389.90', packagePrice: null, discount: null, discountPercent: null });
    expect(
      expectProblem(
        await admin.get(`/vaccine-packages/${pacote}/pricing?unitId=${crypto.randomUUID()}`),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('unitId');
  });

  it('prazo de uso: a dose guarda o prazo da data da venda; vencida, não é aplicada nem agendada e gera o alerta', async () => {
    expectStatus(await condicoes({ usageMonths: 1 }), 200);
    const venda = await vendaPaga();
    const hoje = await hojeEm(mcz);
    const ate = packageUsableUntil(hoje, 1)!;
    let d = await doses(venda.id);
    expect(d.map((x) => [x.package!.usableUntil, x.package!.expired])).toEqual([
      [ate, false],
      [ate, false],
      [ate, false],
    ]);

    // Mudar o prazo do modelo depois não muda o da venda feita.
    expectStatus(await condicoes({ usageMonths: 24 }), 200);
    expect((await doses(venda.id)).map((x) => x.package!.usableUntil)).toEqual([ate, ate, ate]);

    // Agendar depois do prazo é recusado; dentro, passa; remarcar para depois do prazo também é recusado.
    await grade(mcz);
    const tarde = await agendar(mcz, d[0]!.id, 40);
    expect(expectProblem(tarde, 422, 'package.expired').errors?.[0]).toMatchObject({
      path: 'items.0.entitlementId',
      message: `O prazo de uso desta dose termina em ${ate.split('-').reverse().join('/')}`,
    });
    const dentro = await agendar(mcz, d[0]!.id, 3);
    expectStatus(dentro, 201);
    const agendamento = dentro.body as { id: string; version: number };
    expectProblem(
      await admin.post(
        `/appointments/${agendamento.id}/reschedule`,
        { version: agendamento.version, startsAt: await horario(mcz, 40) },
        na(),
      ),
      422,
      'package.expired',
    );

    // Sem alerta de prazo antes do vencimento.
    const alertas = async () => {
      const recepcao = await signInWith(t, net.reception.email, net.reception.password);
      const lista = SalesAlertListSchema.parse((await recepcao.get(`/sales/alerts?unitId=${mcz}`, na())).body);
      return lista.items.filter((a) => a.kind.startsWith('package_')).map((a) => [a.kind, a.refId]);
    };
    expect(await alertas()).toEqual([]);

    // Vencido: a dose aparece vencida, não é aplicada, e o alerta pede a devolução pelo cancelamento (no lugar do atraso).
    t.clock.advance(40 * DIA);
    admin = await entrar('admin', false);
    gerente = await entrar('gerente', false);
    d = await doses(venda.id);
    expect(d.every((x) => x.package!.expired)).toBe(true);
    expectProblem(await opcoes(gerente, mcz, d[0]!.id), 422, 'package.expired');
    expectProblem(await agendar(mcz, d[1]!.id, 1), 422, 'package.expired');
    expect(await alertas()).toEqual([['package_expired', venda.id]]);
  });

  it('entre unidades: a REC (mesmo CNPJ, autorizada) vê o mesmo saldo, aplica e agenda; SSA e FOR, não', async () => {
    // Autorizadas: REC (mesmo CNPJ da MCZ) e SSA (outro CNPJ: não vale para a venda da MCZ até a Etapa 7).
    expectStatus(await condicoes({ unitIds: [rec, ssa] }), 200);
    const venda = await vendaPaga();
    const d = await doses(venda.id);

    // As duas unidades veem o mesmo saldo; SSA (outro CNPJ) e FOR (não autorizada) não veem as doses.
    const ids = d.map((x) => x.id);
    expect((await saldoNa(mcz, venda.id)).map((x) => x.id)).toEqual(ids);
    expect((await saldoNa(rec, venda.id)).map((x) => x.id)).toEqual(ids);
    expect(await saldoNa(ssa, venda.id)).toEqual([]);
    expect(await saldoNa(fortaleza, venda.id)).toEqual([]);

    // Aplicar: SSA e FOR são recusadas; a REC aplica com o lote dela.
    expectProblem(await opcoes(admin, ssa, d[0]!.id), 422, 'package.unit_not_allowed');
    expectProblem(await opcoes(admin, fortaleza, d[0]!.id), 422, 'package.unit_not_allowed');
    await estoqueNaRec();
    expectStatus(await aplicar(gerente, rec, d[0]!.id), 201);

    // A venda continua da MCZ; a dose aplicada é da REC; só o lote da REC sofre a baixa.
    expect(SaleSchema.parse((await admin.get(`/sales/${venda.id}`, na())).body).unitId).toBe(mcz);
    const naRec = await saldoNa(rec, venda.id);
    expect(naRec.map((x) => [x.status, x.soldUnitId, x.applicationUnitId])).toEqual([
      ['applied', mcz, rec],
      ['pending', mcz, null],
      ['pending', mcz, null],
    ]);
    expect((await saldoNa(mcz, venda.id)).map((x) => x.status)).toEqual(naRec.map((x) => x.status));
    const consumos = await inTenant(owner, net.tenantId, (tx) =>
      tx.stockMovement.findMany({ where: { kind: 'consume' }, select: { unitId: true } }),
    );
    expect(consumos.map((c) => c.unitId)).toEqual([rec]);

    // Agendar: a REC agenda a 2ª dose; a SSA é recusada (pela regra da API e pela guarda do banco).
    await grade(rec);
    await grade(ssa);
    expectProblem(await agendar(ssa, d[1]!.id, 3), 422, 'package.unit_not_allowed');
    expectStatus(await agendar(rec, d[1]!.id, 3), 201);
    expect((await saldoNa(mcz, venda.id)).map((x) => x.status)).toEqual(['applied', 'reserved', 'pending']);
  });
});
