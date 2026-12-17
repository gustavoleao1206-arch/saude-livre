import {
  addDays,
  ApplicationLotPatientListSchema,
  ApplicationOptionsSchema,
  CrmContactListPageSchema,
  type DoseEntitlement,
  DoseEntitlementPageSchema,
  instantOf,
  localDateTimeOf,
  PatientPackageListSchema,
  PackageJourneyPageSchema,
  SaleSchema,
  SessionContextSchema,
  VaccineApplicationListSchema,
  VaccineApplicationSchema,
  VaccinePackageDetailSchema,
  VaccineSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createUser, systemRoleIds, expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { diaAberto } from '../support/appointments.js';
import { semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

/**
 * M09 Pacotes, C-26 (pedido de 28/11/2026): a aba "Meus pacotes", o estorno com o produto descartado (teste 10), as
 * pessoas vacinadas com um lote e a origem da dose no histórico (sl_test).
 */
describe('Pacotes: "Meus pacotes", estorno com descarte e pacientes por lote (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let recepcao: TestBrowser;
  let mcz: string;
  let familia: Familia;
  let sup: Suprimentos;
  let hpv: string;
  let pacote: string;

  const na = () => ({ headers: { ...chave().headers, 'X-Unit-Id': mcz } });
  const venda = async (pagar: boolean) => {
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
    const confirmada = await admin.post(`/sales/${rascunho.id}/confirm`, { version: rascunho.version }, na());
    expectStatus(confirmada, 200);
    if (!pagar) return SaleSchema.parse(confirmada.body);
    const paga = await admin.post(
      `/sales/${rascunho.id}/payments`,
      { method: 'cash', amount: '333.33', tendered: '333.33' },
      na(),
    );
    expectStatus(paga, 201);
    return SaleSchema.parse(paga.body);
  };
  const doses = async (saleId: string): Promise<DoseEntitlement[]> =>
    DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${mcz}&saleId=${saleId}`, na())).body,
    ).items.sort((a, b) => a.package!.position - b.package!.position || a.doseIndex - b.doseIndex);
  const aplicar = async (id: string) => {
    const o = ApplicationOptionsSchema.parse(
      (await gerente.get(`/applications/options?unitId=${mcz}&entitlementId=${id}`, na())).body,
    );
    const res = await gerente.post(
      '/applications',
      {
        unitId: mcz,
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
    expectStatus(res, 201);
    return VaccineApplicationSchema.parse(res.body);
  };
  const meusPacotes = async (nav = recepcao) => {
    const res = await nav.get(`/patients/${familia.filhoId}/packages?unitId=${mcz}`, na());
    expectStatus(res, 200);
    return PatientPackageListSchema.parse(res.body);
  };
  const movimentosDoLote = () =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.stockMovement.findMany({
        where: { lotId: sup.loteId, kind: { in: ['consume', 'application_reversal', 'loss'] } },
        orderBy: { recordedAt: 'asc' },
        select: { kind: true, onHandDelta: true, reason: true },
      }),
    );
  const auditoria = (action: string) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action }, orderBy: { occurredAt: 'asc' }, select: { changes: true } }),
    );

  const agendar = async (entitlementId: string) => {
    const me = SessionContextSchema.parse((await admin.get('/me')).body);
    const unit = me.units.find((u) => u.id === mcz)!;
    expectStatus(
      await admin.put(
        `/appointment-schedules/${mcz}`,
        {
          version: 0,
          slotMinutes: 30,
          capacityPerSlot: 5,
          minNoticeMinutes: 0,
          maxAdvanceDays: 90,
          hours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: '08:00', end: '18:00' })),
        },
        { headers: { 'X-Unit-Id': mcz } },
      ),
      200,
    );
    const dia = diaAberto(addDays(localDateTimeOf(t.clock.now(), unit.timezone).date, 3), unit);
    const horario = instantOf(dia, '09:00', unit.timezone).toISOString();
    const agenda = await admin.post(
      '/appointments',
      { unitId: mcz, patientId: familia.filhoId, startsAt: horario, items: [{ entitlementId }] },
      na(),
    );
    expectStatus(agenda, 201);
    return { horario, id: (agenda.body as { id: string }).id };
  };
  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    mcz = net.manager.unitIds[0]!;
    const cnpj = (await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: mcz } })))
      .legalEntityId;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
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
    const criado = await admin.post(
      '/vaccine-packages',
      {
        name: 'Pacote 1º ano',
        items: [
          { vaccineId: sup.vacinaId, doses: 2, intervalDays: 30 },
          { vaccineId: hpv, doses: 1 },
        ],
      },
      chave(),
    );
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
    expectNoInternalFields([...admin.responses, ...gerente.responses, ...recepcao.responses]);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('"Meus pacotes": contratadas, aplicadas, disponíveis, próximo retorno, pago e a receber, e a linha de cada dose', async () => {
    const paga = await venda(true);
    const d = await doses(paga.id);
    const aplicada = await aplicar(d[0]!.id);
    // A 2ª dose da gripe agendada daqui a 3 dias ou no próximo dia aberto, às 9h na unidade.
    const { horario } = await agendar(d[1]!.id);
    // Outra venda, confirmada e sem pagamento: tudo a receber.
    const aberta = await venda(false);

    const lista = await meusPacotes();
    expect(lista.items.map((p) => p.saleId)).toEqual([aberta.id, paga.id]);
    const [semPagar, pacoteUsado] = lista.items as [(typeof lista.items)[0], (typeof lista.items)[0]];
    expect(semPagar).toMatchObject({ total: '333.33', paid: '0.00', toReceive: '333.33', applied: 0, available: 3 });
    expect(pacoteUsado).toMatchObject({
      packageId: pacote,
      packageName: 'Pacote 1º ano',
      versionNumber: 1,
      soldUnit: { id: mcz },
      payer: { personId: familia.maeId },
      contracted: 3,
      applied: 1,
      available: 2,
      cancelled: 0,
      total: '333.33',
      paid: '333.33',
      toReceive: '0.00',
      nextReturn: { kind: 'scheduled', at: horario, unit: { id: mcz } },
      usableUntil: null,
    });
    expect(pacoteUsado.sold.name).not.toBe('');
    expect(pacoteUsado.doses.map((x) => [x.vaccineId, x.doseIndex, x.vaccineDoses, x.status])).toEqual([
      [sup.vacinaId, 1, 2, 'applied'],
      [sup.vacinaId, 2, 2, 'reserved'],
      [hpv, 1, 1, 'pending'],
    ]);
    expect(pacoteUsado.doses[0]!.application).toMatchObject({
      applicationId: aplicada.id,
      dose: 'D1',
      unit: { id: mcz },
      lot: { id: sup.loteId },
      professional: { userId: net.manager.id, name: 'Gil Gerente Fictício' },
    });
    expect(pacoteUsado.doses[1]!.scheduled).toMatchObject({ startsAt: horario, unit: { id: mcz } });
    expect(pacoteUsado.doses[2]).toMatchObject({ scheduled: null, application: null });

    // Leitura auditada, só com as contagens; quem aplica (sem vendas) também lê.
    expect((await auditoria('package.statement_viewed')).map((e) => e.changes)).toEqual([{ packages: 2, doses: 6 }]);
    expect((await meusPacotes(gerente)).items).toHaveLength(2);
    // Unidade sem acesso: recusada no campo.
    expect(
      expectProblem(
        await recepcao.get(`/patients/${familia.filhoId}/packages?unitId=${net.manager.unitIds[1]!}`, na()),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('unitId');
  });

  it('fila da recepção separa pagamento, aplicação e agendamento e não expõe ficha de outra unidade', async () => {
    const request = (fields: object = {}) => recepcao.post('/package-journeys/query', { unitId: mcz, ...fields }, na());
    const journey = async (fields: object = {}) => {
      const res = await request(fields);
      expectStatus(res, 200);
      return PackageJourneyPageSchema.parse(res.body);
    };
    expect((await journey()).total).toBe(0);
    const model = VaccinePackageDetailSchema.parse((await admin.get(`/vaccine-packages/${pacote}`)).body);
    expectStatus(
      await admin.post(`/vaccine-packages/${pacote}/versions`, {
        version: model.version,
        usageMonths: 1,
        items: [
          { vaccineId: sup.vacinaId, doses: 3 },
          { vaccineId: hpv, doses: 2 },
        ],
      }),
      200,
    );
    const sale = await venda(true);
    const d = await doses(sale.id);
    await aplicar(d[0]!.id);
    await aplicar(d[1]!.id);
    const { horario: startsAt } = await agendar(d[2]!.id);
    const saleItemId = sale.items[0]!.id;
    const queue = await journey({ filter: 'unscheduled', text: 'mÁria' });
    expect(queue).toMatchObject({
      total: 1,
      unscheduled: 1,
      expired: 0,
      detail: null,
      rows: [
        {
          saleItemId,
          person: 'Joana Isolamento A',
          contracted: 5,
          applied: 2,
          scheduled: 1,
          unscheduled: 2,
          expired: 0,
          review: 0,
          cancelled: 0,
          nextAt: startsAt,
          incomplete: false,
          payment: 'paid',
        },
      ],
    });
    expect(JSON.stringify(queue)).not.toContain(familia.filhoId);
    expect((await journey({ text: 'JOANA' })).total).toBe(1);
    expect((await journey({ text: '#' + String(sale.number) })).total).toBe(1);
    expect((await journey({ filter: 'completed' })).total).toBe(0);
    expect((await journey({ text: 'Inexistente' })).total).toBe(0);
    expect((await journey({ offset: 20 })).rows).toEqual([]);
    expect((await journey({ saleItemId })).detail).toMatchObject({
      personId: familia.filhoId,
      termVersion: 1,
      reserved: [d[2]!.id],
      statement: { versionNumber: 2, applied: 2, available: 3, paid: '333.33', toReceive: '0.00' },
    });
    expect((await movimentosDoLote()).filter((m) => m.kind === 'consume')).toHaveLength(2);
    expectProblem(await request({ saleItemId: crypto.randomUUID() }), 404, 'resource.not_found');
    expectProblem(await request({ unitId: net.manager.unitIds[1] }), 404, 'resource.not_found');
    expectStatus(await request({ text: 'a'.repeat(91) }), 400);
    const log = await auditoria('package.journey_viewed');
    expect(log.some((row) => JSON.stringify(row.changes).includes('Isolamento'))).toBe(false);
    expect(log.some((row) => (row.changes as { detail: boolean }).detail)).toBe(true);

    t.clock.advance(40 * 86400_000);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const expired = await journey({ filter: 'expired' });
    expect(expired).toMatchObject({
      total: 1,
      rows: [{ payment: 'paid', applied: 2, expired: 3, scheduled: 0, unscheduled: 0, nextAt: null }],
    });
    expect((await movimentosDoLote()).filter((m) => m.kind === 'consume')).toHaveLength(2);
  });

  it('perfil de caixa fica só com o estado da agenda, sem horário, unidade, reserva ou identificador', async () => {
    const roles = await systemRoleIds(owner, net.tenantId);
    const caixa = (
      await createUser(t, admin, { memberships: [{ roleId: roles.cashier, unitId: mcz }] }, { login: true })
    ).browser!;
    const sale = await venda(true);
    const d = await doses(sale.id);
    const { id, horario } = await agendar(d[0]!.id);
    const item = sale.items[0]!;
    const res = await caixa.post('/package-journeys/query', { unitId: mcz, saleItemId: item.id }, na());
    expectStatus(res, 200);
    const queue = PackageJourneyPageSchema.parse(res.body);
    expect(queue.rows[0]).toMatchObject({ scheduled: 1, unscheduled: 2, nextAt: null, today: false });
    expect(queue.detail?.reserved).toEqual([]);
    for (const statement of [queue.detail?.statement, (await meusPacotes(caixa)).items[0]]) {
      expect(statement).toMatchObject({ nextReturn: null, paid: '333.33' });
      expect(statement!.doses[0]).toMatchObject({ scheduled: null, status: 'reserved', scheduledRestricted: true });
      expect(JSON.stringify(statement)).not.toContain(id);
      expect(JSON.stringify(statement)).not.toContain(horario);
    }
    expect((await meusPacotes()).items[0]!.doses[0]!.scheduled?.appointmentId).toBe(id);
  });

  it('intercâmbio entre CNPJs libera o saldo só na unidade da versão, sem expor a venda ou os eventos da origem', async () => {
    const roles = await systemRoleIds(owner, net.tenantId);
    const ssa = net.units.find((u) => u.code === 'SSA-01')!.id;
    const fortaleza = net.units.find((u) => u.code === 'FOR-01')!.id;
    const local = (
      await createUser(t, admin, { memberships: [{ roleId: roles.reception, unitId: ssa }] }, { login: true })
    ).browser!;
    const original = VaccinePackageDetailSchema.parse((await admin.get(`/vaccine-packages/${pacote}`)).body);
    expectStatus(
      await admin.post(`/vaccine-packages/${pacote}/versions`, {
        version: original.version,
        unitIds: [ssa],
        items: [{ vaccineId: sup.vacinaId, doses: 3 }],
      }),
      200,
    );
    const sale = await venda(true);
    const d = await doses(sale.id);
    const app = await aplicar(d[0]!.id);
    const slot = await agendar(d[1]!.id);
    const lista = async (nav: TestBrowser, unitId: string) => {
      const response = await nav.get(`/patients/${familia.filhoId}/packages?unitId=${unitId}`, {
        headers: { 'X-Unit-Id': unitId },
      });
      expectStatus(response, 200);
      return PatientPackageListSchema.parse(response.body).items;
    };
    expect(await lista(local, ssa)).toHaveLength(0);
    expectStatus(await admin.patch('/finance/intercompany/settings', { version: 0, crossEntityEnabled: true }), 200);
    expect(await lista(admin, fortaleza)).toHaveLength(0);
    const [statement] = await lista(local, ssa);
    expect(statement).toMatchObject({
      nextReturn: null,
      contracted: 3,
      applied: 1,
      available: 2,
      total: null,
      paid: null,
      toReceive: null,
      payer: null,
    });
    expect(statement!.doses[0]).toMatchObject({ status: 'applied', application: null, applicationRestricted: true });
    expect(statement!.doses[1]).toMatchObject({ status: 'reserved', scheduled: null, scheduledRestricted: true });
    expect(JSON.stringify(statement)).not.toContain(slot.id);
    expect(JSON.stringify(statement)).not.toContain(slot.horario);
    expect(JSON.stringify(statement)).not.toContain(app.id);
    expect(JSON.stringify(statement)).not.toContain('333.33');
    expect((await lista(admin, ssa))[0]).toMatchObject({ paid: '333.33', nextReturn: { at: slot.horario } });
    expectProblem(
      await local.post(
        '/package-journeys/query',
        { unitId: ssa, saleItemId: sale.items[0]!.id },
        { headers: { ...chave().headers, 'X-Unit-Id': ssa } },
      ),
      404,
      'resource.not_found',
    );
  });

  it('retornos no CRM separam avulsas, retiram a dose agendada e revalidam o vencimento antes de registrar contato', async () => {
    const contatos = async () => {
      const res = await recepcao.get(`/crm/contact-list?unitId=${mcz}&list=purchased&origin=package`, {
        ...na(),
        csrf: true,
      });
      expectStatus(res, 200);
      return CrmContactListPageSchema.parse(res.body).items.flatMap((r) =>
        r.lines.flatMap((line) => line.purchased.map((dose) => dose.entitlementId)),
      );
    };
    expect(await contatos()).toEqual([]);
    const model = VaccinePackageDetailSchema.parse((await admin.get(`/vaccine-packages/${pacote}`)).body);
    expectStatus(
      await admin.post(`/vaccine-packages/${pacote}/versions`, {
        version: model.version,
        usageMonths: 1,
        items: [{ vaccineId: sup.vacinaId, doses: 2 }],
      }),
      200,
    );
    const sale = await venda(true);
    const d = await doses(sale.id);
    expect(await contatos()).toEqual(d.map((e) => e.id));
    const { horario, id } = await agendar(d[0]!.id);
    // A segunda dose da mesma linha não dispara um segundo lembrete enquanto há horário.
    expect(await contatos()).toEqual([]);
    const registrar = () =>
      recepcao.post(
        '/crm/contacts',
        {
          unitId: mcz,
          list: 'purchased',
          origin: 'package',
          personId: familia.filhoId,
          channel: 'whatsapp',
          groups: ['influenza'],
          outcome: 'no_answer',
        },
        na(),
      );
    expectProblem(await registrar(), 409, 'crm.not_in_list');
    t.clock.advance(Date.parse(horario) - t.clock.now().getTime() + 3600_000);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const { version } = (await recepcao.get(`/appointments/${id}`, na())).body as { version: number };
    expectStatus(await recepcao.post(`/appointments/${id}/no-show`, { version }, na()), 200);
    expect(await contatos()).toEqual(d.map((e) => e.id));
    expect((await movimentosDoLote()).filter((m) => m.kind === 'consume')).toHaveLength(0);
    t.clock.advance(40 * 86400_000);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    expect(await contatos()).toEqual([]);
    expectProblem(await registrar(), 409, 'crm.not_in_list');
  });

  it('estorno com o produto descartado: a pessoa recupera a dose, o lote registra a perda e a correção fica auditada', async () => {
    const paga = await venda(true);
    const d = await doses(paga.id);
    const primeira = await aplicar(d[0]!.id);
    expect(primeira.origin).toEqual({ kind: 'package', packageName: 'Pacote 1º ano' });

    // Quem aplicou não estorna; outra pessoa estorna informando o descarte.
    const estornar = (nav: TestBrowser, id: string, corpo: object) =>
      nav.post(`/applications/${id}/reversal`, corpo, chave());
    expectProblem(
      await estornar(gerente, primeira.id, { reason: 'Registro na pessoa errada', lossReason: 'broken' }),
      403,
      'application.self_reversal',
    );
    expectStatus(await estornar(admin, primeira.id, { reason: 'Registro na pessoa errada', lossReason: 'pizza' }), 400);
    const res = await estornar(admin, primeira.id, { reason: 'Registro na pessoa errada', lossReason: 'broken' });
    expectStatus(res, 200);
    expect(VaccineApplicationSchema.parse(res.body)).toMatchObject({ productDiscarded: true });
    expect((await doses(paga.id))[0]!.status).toBe('pending');
    // No lote: o consumo, a devolução da dose e a perda física (o disponível não volta).
    expect((await movimentosDoLote()).map((m) => [m.kind, m.onHandDelta, m.reason])).toEqual([
      ['consume', -1, null],
      ['application_reversal', 1, null],
      ['loss', -1, 'broken'],
    ]);

    // Sem o descarte, a dose volta ao lote e a pessoa também recupera a dose.
    const segunda = await aplicar(d[0]!.id);
    const semDescarte = await estornar(admin, segunda.id, { reason: 'Vacina errada no registro' });
    expectStatus(semDescarte, 200);
    expect(VaccineApplicationSchema.parse(semDescarte.body).productDiscarded).toBe(false);
    expect((await movimentosDoLote()).map((m) => m.kind)).toEqual([
      'consume',
      'application_reversal',
      'loss',
      'consume',
      'application_reversal',
    ]);
    const eventos = await auditoria('application.reversed');
    // Os dois estornos têm o mesmo horário no relógio do teste: a ordem não conta.
    expect(eventos).toHaveLength(2);
    const mudancas = eventos.map((e) => e.changes as Record<string, unknown>);
    const comDescarte = mudancas.find((c) => c.productDiscarded === true)!;
    expect(comDescarte).toMatchObject({ lossReason: 'broken' });
    expect(typeof comDescarte.lossMovementId).toBe('string');
    expect(mudancas.find((c) => c.productDiscarded === false)).toEqual({ productDiscarded: false });

    // As duas aplicações ficam no histórico (estornadas), com a origem e o descarte.
    const historico = VaccineApplicationListSchema.parse(
      (await gerente.get(`/patients/${familia.filhoId}/applications`)).body,
    ).items;
    expect(historico.map((a) => [a.id, a.reversed !== null, a.productDiscarded, a.origin.kind])).toEqual([
      [segunda.id, true, false, 'package'],
      [primeira.id, true, true, 'package'],
    ]);
  });

  it('pessoas vacinadas com o lote: nas unidades de quem lê, com a origem e as estornadas; leitura auditada', async () => {
    const paga = await venda(true);
    const d = await doses(paga.id);
    const aplicada = await aplicar(d[0]!.id);
    const res = await gerente.get(`/applications/by-lot?lotId=${sup.loteId}`);
    expectStatus(res, 200);
    const lote = ApplicationLotPatientListSchema.parse(res.body);
    expect(lote.lot).toMatchObject({ id: sup.loteId, number: 'LA1', manufacturer: 'Fabricante A' });
    expect(lote.items).toHaveLength(1);
    expect(lote.items[0]).toMatchObject({
      applicationId: aplicada.id,
      patient: { personId: familia.filhoId, name: aplicada.patient.name },
      unit: { id: mcz, name: aplicada.unit.name },
      vaccineName: sup.vacinaNome,
      dose: 'D1',
      appliedAt: aplicada.applied.at,
      reversed: false,
      origin: { kind: 'package', packageName: 'Pacote 1º ano' },
    });
    expect((await auditoria('application.lot_patients_viewed')).map((e) => e.changes)).toEqual([{ results: 1 }]);
    // Quem não lê aplicações (a Recepção) não consulta; lote inexistente é 404.
    expectStatus(await recepcao.get(`/applications/by-lot?lotId=${sup.loteId}`), 403);
    expectProblem(await gerente.get(`/applications/by-lot?lotId=${crypto.randomUUID()}`), 404, 'resource.not_found');
  });
});
