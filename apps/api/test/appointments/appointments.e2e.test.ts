import {
  type AppointmentDetail,
  AppointmentAvailabilitySchema,
  AppointmentContactSchema,
  AppointmentDetailSchema,
  AppointmentFollowUpListSchema,
  AppointmentListSchema,
  AppointmentNextDosesSchema,
  AppointmentOccupancySchema,
  AppointmentPatientAttendanceSchema,
  AppointmentSeriesCreatedSchema,
  AppointmentSeriesPlanSchema,
  ApplicationOptionsSchema,
  ScheduleExceptionListSchema,
  ScheduleExceptionSchema,
  StockAlertListSchema,
  UnitScheduleSchema,
  addDays,
  addToDate,
  instantOf,
  seriesEntries,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { JobTenantsService } from '../../src/core/maintenance/job-tenants.service.js';
import { MessageQueueService } from '../../src/modules/messaging/message-queue.service.js';
import { reactivateTenant, suspendTenant } from '../../src/scripts/platform/platform-ops.js';
import { InboundMessagesService } from '../../src/modules/messaging/inbound-messages.service.js';
import { AppointmentsJobService } from '../../src/modules/appointments/appointments-job.service.js';
import { DisabledMessagingProvider, MESSAGING_PROVIDER } from '../../src/modules/messaging/messaging-provider.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  HOUR,
  type TestApp,
  type TestBrowser,
} from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createUser, expectNoInternalFields, signInAdmin, signInWith, systemRoleIds } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { adulto, chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';
import { semearPacotes } from '../support/packages.js';
import {
  type Agenda,
  agendaDe,
  direitoDe,
  divergencias,
  GRADE,
  naUnidade,
  receberLote,
  relogioDaAgenda,
  respostaWhatsapp,
  saldoDe,
  soUnidade,
  venderDoses,
} from './support.js';

const DIA = 24 * HOUR;

/** M07a (ADR-0018 e ADR-0019): a agenda na unidade pela API, com o estoque, a venda, a aplicação e o WhatsApp. */
describe('M07a: agenda na unidade, reserva e confirmação pelo WhatsApp simulado (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let recepcao: TestBrowser;
  let unidade: string;
  let familia: Familia;
  let sup: Suprimentos;
  let ana: { id: string; telefone: string };
  let ag: Agenda;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp({ clock: relogioDaAgenda() });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    unidade = net.reception.unitId;
    const unit = await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } }));
    ag = agendaDe(t.clock, unit.timezone);
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    expectStatus(
      await admin.post(
        '/sale-prices',
        { itemKind: 'vaccine', itemId: sup.vacinaId, unitId: null, price: '150.00' },
        chave(),
      ),
      201,
    );
    const pessoa = await admin.post('/patients', adulto(t.clock.now()), naUnidade(unidade));
    expectStatus(pessoa, 201);
    ana = { id: (pessoa.body as { id: string }).id, telefone: '5582988771122' };
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses, ...recepcao.responses]);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const job = () => t.app.get(AppointmentsJobService).runOnce();
  const fila = () => t.app.get(MessageQueueService).runOnce();
  const responder = (corpo: object) => t.app.get(InboundMessagesService).handle(corpo);
  const configurarGrade = async () => {
    const res = await gerente.put(`/appointment-schedules/${unidade}`, GRADE, soUnidade(unidade));
    expectStatus(res, 200);
    return UnitScheduleSchema.parse(res.body);
  };
  const agendar = async (nav: TestBrowser, corpo: Record<string, unknown>, status = 201) => {
    const res = await nav.post('/appointments', { unitId: unidade, ...corpo }, naUnidade(unidade));
    expectStatus(res, status);
    return AppointmentDetailSchema.parse(res.body);
  };
  const ver = async (id: string, nav: TestBrowser = recepcao) => {
    const res = await nav.get(`/appointments/${id}`, soUnidade(unidade));
    expectStatus(res, 200);
    return AppointmentDetailSchema.parse(res.body);
  };
  const pendencias = async (nav: TestBrowser = recepcao) => {
    const res = await nav.get(`/appointments/follow-up?unitId=${unidade}`, soUnidade(unidade));
    expectStatus(res, 200);
    return AppointmentFollowUpListSchema.parse(res.body);
  };
  const saldo = (lotId = sup.loteId) => saldoDe(owner, net.tenantId, unidade, lotId);
  const direito = (id: string) => direitoDe(owner, net.tenantId, id);
  /** Depois de mexer no relógio, a sessão ociosa expira: a Recepção entra de novo. */
  const voltarRecepcao = async () => {
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
  };
  const mensagemDe = (a: AppointmentDetail, template: string) => a.messages.find((m) => m.template === template)!;

  it('grade (AG1): só o Gerente configura; a Recepção agenda; o Aplicador só vê; exceção fecha o dia', async () => {
    const papeis = await systemRoleIds(owner, net.tenantId);
    const { browser } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: papeis.vaccinator, unitId: unidade }] },
      { login: true },
    );
    const aplicador = browser!;
    expectProblem(
      await recepcao.put(`/appointment-schedules/${unidade}`, GRADE, soUnidade(unidade)),
      403,
      'access.forbidden',
    );
    const antes = UnitScheduleSchema.parse(
      (await aplicador.get(`/appointment-schedules/${unidade}`, soUnidade(unidade))).body,
    );
    expect(antes).toMatchObject({ configured: false, version: 0, slotMinutes: 30, capacityPerSlot: 1 });
    // M07c (ADR-0044): sem grade própria vale o horário padrão da rede (seg a sex, 8h às 18h: 20 horários).
    const padrao = AppointmentAvailabilitySchema.parse(
      (
        await aplicador.get(
          `/appointments/availability?unitId=${unidade}&date=${addDays(ag.hoje(), 1)}`,
          soUnidade(unidade),
        )
      ).body,
    );
    expect(padrao).toMatchObject({ closedReason: null, holiday: null });
    expect(padrao.slots).toHaveLength(20);
    expect(padrao.slots[0]).toMatchObject({ time: '08:00', capacity: 1, available: 1, bookable: true });
    expect(padrao.slots.at(-1)?.time).toBe('17:30');
    const grade = await configurarGrade();
    expect(grade).toMatchObject({ configured: true, version: 1, slotMinutes: 30, capacityPerSlot: 2 });
    expect(grade.hours).toHaveLength(7);
    // Versão velha: conflito.
    expectProblem(
      await gerente.put(`/appointment-schedules/${unidade}`, GRADE, soUnidade(unidade)),
      409,
      'resource.version_conflict',
    );

    const dia = addDays(ag.hoje(), 2);
    const livre = AppointmentAvailabilitySchema.parse(
      (
        await aplicador.get(
          `/appointments/availability?unitId=${unidade}&date=${dia}&vaccineId=${sup.vacinaId}`,
          soUnidade(unidade),
        )
      ).body,
    );
    expect(livre.closedReason).toBeNull();
    expect(livre.slots.map((s) => s.time)).toHaveLength(20);
    expect(livre.slots[0]).toMatchObject({ time: '08:00', capacity: 2, booked: 0, available: 2, bookable: true });
    // 20 doses, 11 presas numa perda pendente: 9 livres que valem na data.
    expect(livre.stock).toEqual({ vaccineId: sup.vacinaId, validDoses: 9 });

    const excecao = await gerente.post(
      `/appointment-schedules/${unidade}/exceptions`,
      { date: dia, kind: 'closed', reason: 'Feriado municipal' },
      naUnidade(unidade),
    );
    expectStatus(excecao, 201);
    const e = ScheduleExceptionSchema.parse(excecao.body);
    expect(e).toMatchObject({ date: dia, kind: 'closed', affectedAppointments: 0 });
    expectProblem(
      await recepcao.post(
        `/appointment-schedules/${unidade}/exceptions`,
        { date: addDays(dia, 1), kind: 'closed', reason: 'Dedetização' },
        naUnidade(unidade),
      ),
      403,
      'access.forbidden',
    );
    const fechado = AppointmentAvailabilitySchema.parse(
      (await recepcao.get(`/appointments/availability?unitId=${unidade}&date=${dia}`, soUnidade(unidade))).body,
    );
    expect(fechado).toMatchObject({ closedReason: 'exception', exceptionReason: 'Feriado municipal', slots: [] });
    expectProblem(
      await recepcao.post(
        '/appointments',
        { unitId: unidade, patientId: ana.id, startsAt: `${dia}T12:00:00.000Z`, items: [{ vaccineId: sup.vacinaId }] },
        naUnidade(unidade),
      ),
      409,
      'appointment.slot_unavailable',
    );
    const lista = ScheduleExceptionListSchema.parse(
      (
        await aplicador.get(
          `/appointment-schedules/${unidade}/exceptions?from=${ag.hoje()}&to=${addDays(ag.hoje(), 30)}`,
          soUnidade(unidade),
        )
      ).body,
    );
    expect(lista.items.map((x) => x.id)).toEqual([e.id]);
    expectStatus(await gerente.delete(`/appointment-schedules/${unidade}/exceptions/${e.id}`, soUnidade(unidade)), 204);

    // O Aplicador vê a agenda, mas não agenda.
    expectProblem(
      await aplicador.post(
        '/appointments',
        { unitId: unidade, patientId: ana.id, startsAt: ag.horario(1, '09:00'), items: [{ vaccineId: sup.vacinaId }] },
        naUnidade(unidade),
      ),
      403,
      'access.forbidden',
    );
    expectStatus(
      await aplicador.get(
        `/appointments?unitId=${unidade}&from=${ag.hoje()}&to=${addDays(ag.hoje(), 7)}`,
        soUnidade(unidade),
      ),
      200,
    );
    const auditoria = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: { startsWith: 'appointment.schedule' } }, orderBy: { id: 'asc' } }),
    );
    expect(auditoria.map((a) => a.action)).toEqual([
      'appointment.schedule_updated',
      'appointment.schedule_exception_created',
      'appointment.schedule_exception_removed',
    ]);
    expect(auditoria[0]!.changes).toEqual({
      slotMinutes: 30,
      capacityPerSlot: 2,
      minNoticeMinutes: 0,
      maxAdvanceDays: 60,
      periods: 7,
    });
    expectNoInternalFields(aplicador.responses);
  });

  it('agendar (AG2, AG3): reserva pelo FEFO a 7 dias, vaga e encaixe, remarcar e cancelar liberam a dose', async () => {
    await configurarGrade();
    const { direitos } = await venderDoses(admin, unidade, {
      vacinaId: sup.vacinaId,
      beneficiarioId: familia.filhoId,
      pagadorId: familia.maeId,
      quantidade: 2,
    });
    const [e1] = direitos as [string, string];

    const a = await agendar(recepcao, {
      patientId: familia.filhoId,
      startsAt: ag.horario(3, '09:00'),
      items: [{ entitlementId: e1 }],
    });
    expect(a).toMatchObject({ status: 'scheduled', time: '09:00', patient: { id: familia.filhoId, isMinor: true } });
    expect(a.items[0]).toMatchObject({
      entitlementId: e1,
      toSell: false,
      status: 'open',
      reservationState: 'reserved',
      reservation: { lotId: sup.loteId },
    });
    expect((await direito(e1)).status).toBe('reserved');
    expect((await saldo()).reserved).toBe(1);
    // A mesma dose em dois agendamentos ativos: não (regra 3).
    expectProblem(
      await recepcao.post(
        '/appointments',
        {
          unitId: unidade,
          patientId: familia.filhoId,
          startsAt: ag.horario(3, '10:00'),
          items: [{ entitlementId: e1 }],
        },
        naUnidade(unidade),
      ),
      409,
      'appointment.entitlement_unavailable',
    );
    // A dose de outra pessoa: não.
    expectProblem(
      await recepcao.post(
        '/appointments',
        {
          unitId: unidade,
          patientId: ana.id,
          startsAt: ag.horario(3, '10:00'),
          items: [{ entitlementId: direitos[1] }],
        },
        naUnidade(unidade),
      ),
      409,
      'appointment.entitlement_unavailable',
    );

    // Vaga: 2 por horário. A segunda entra; a terceira, não: desde o M07c (ADR-0044) não se agenda acima das vagas,
    // nem com o motivo do encaixe (o encaixe extraordinário é pela fila, fora da grade).
    await agendar(gerente, {
      patientId: ana.id,
      startsAt: ag.horario(3, '09:00'),
      items: [{ vaccineId: sup.vacinaId }],
    });
    expectProblem(
      await recepcao.post(
        '/appointments',
        { unitId: unidade, patientId: ana.id, startsAt: ag.horario(3, '09:00'), items: [{ vaccineId: sup.vacinaId }] },
        naUnidade(unidade),
      ),
      409,
      'appointment.slot_full',
    );
    expectProblem(
      await recepcao.post(
        '/appointments',
        {
          unitId: unidade,
          patientId: familia.maeId,
          startsAt: ag.horario(3, '09:00'),
          items: [{ vaccineId: sup.vacinaId }],
          overbookReason: 'travel',
        },
        naUnidade(unidade),
      ),
      409,
      'appointment.slot_full',
    );
    // A mesma pessoa não tem dois horários no mesmo instante; no horário seguinte, sim.
    const seguinte = await agendar(recepcao, {
      patientId: ana.id,
      startsAt: ag.horario(3, '09:30'),
      items: [{ vaccineId: sup.vacinaId }],
    });
    expect(seguinte).toMatchObject({ kind: 'scheduled', slotted: true, overbookReason: null, authorizedBy: null });
    expect(seguinte.warnings.map((w) => w.kind)).not.toContain('overbooked');
    expect(seguinte.items[0]).toMatchObject({ toSell: true, reservationState: 'reserved' });
    expect((await saldo()).reserved).toBe(3);
    // Fora da grade e no passado.
    for (const startsAt of [ag.horario(3, '07:30'), ag.horario(3, '09:10'), ag.horario(0, '08:00')]) {
      expectProblem(
        await recepcao.post(
          '/appointments',
          { unitId: unidade, patientId: ana.id, startsAt, items: [{ vaccineId: sup.vacinaId }] },
          naUnidade(unidade),
        ),
        409,
        'appointment.slot_unavailable',
      );
    }

    // Remarcar para daqui a 21 dias (segunda): a reserva cai (a 7 dias ela volta pelo job) e o aviso vai para a fila.
    const remarcado = await recepcao.post(
      `/appointments/${a.id}/reschedule`,
      { version: a.version, startsAt: ag.horario(21, '10:00') },
      naUnidade(unidade),
    );
    expectStatus(remarcado, 201);
    const novo = AppointmentDetailSchema.parse(remarcado.body);
    expect(novo).toMatchObject({ rescheduledFromId: a.id, status: 'scheduled', date: addDays(ag.hoje(), 21) });
    expect(novo.items[0]).toMatchObject({ entitlementId: e1, reservationState: 'waiting', reservation: null });
    expect(mensagemDe(novo, 'appointment_rescheduled')).toMatchObject({ status: 'queued', simulated: false });
    const velho = await ver(a.id);
    expect(velho).toMatchObject({ status: 'rescheduled', rescheduledToId: novo.id, cancelled: null });
    expect(velho.items[0]).toMatchObject({ status: 'released', releasedReason: 'rescheduled' });
    expect((await direito(e1)).status).toBe('scheduled');
    expect((await saldo()).reserved).toBe(2);
    // Versão velha não remarca de novo (o horário já está remarcado).
    expectProblem(
      await recepcao.post(`/appointments/${a.id}/cancel`, { version: a.version, reason: 'other' }, naUnidade(unidade)),
      409,
      'appointment.invalid_transition',
    );

    // Cancelar: a dose volta a pendente e o aviso de cancelamento entra na fila.
    const cancelado = await recepcao.post(
      `/appointments/${novo.id}/cancel`,
      { version: novo.version, reason: 'patient_request' },
      naUnidade(unidade),
    );
    expectStatus(cancelado, 200);
    const c = AppointmentDetailSchema.parse(cancelado.body);
    expect(c).toMatchObject({ status: 'cancelled', cancelled: { reason: 'patient_request' } });
    expect(mensagemDe(c, 'appointment_cancelled').status).toBe('queued');
    expect((await direito(e1)).status).toBe('pending');
    expect(await divergencias(owner, net.tenantId)).toBe(0);

    const lista = AppointmentListSchema.parse(
      (
        await recepcao.get(
          `/appointments?unitId=${unidade}&from=${ag.hoje()}&to=${addDays(ag.hoje(), 30)}`,
          soUnidade(unidade),
        )
      ).body,
    );
    expect(lista.items.map((i) => i.status).sort()).toEqual(['cancelled', 'rescheduled', 'scheduled', 'scheduled']);
    // A auditoria não guarda nome nem vacina.
    const criados = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'appointment.created' } }),
    );
    expect(criados).toHaveLength(3);
    for (const ev of criados) {
      expect(Object.keys(ev.changes as object).sort()).toEqual(
        ['beforeDueDate', 'date', 'items', 'kind', 'reserved', 'time', 'toSell'].sort(),
      );
      expect(ev.entityLabel).toBeNull();
    }
    expect(JSON.stringify(lista)).not.toMatch(/cpf/i);
  });

  it('chegada (item 5), venda na chegada (M05) e aplicação (M08) consomem a reserva; o horário fica atendido', async () => {
    await configurarGrade();
    const { direitos } = await venderDoses(admin, unidade, {
      vacinaId: sup.vacinaId,
      beneficiarioId: familia.filhoId,
      pagadorId: familia.maeId,
    });
    const crianca = await agendar(recepcao, {
      patientId: familia.filhoId,
      startsAt: ag.horario(0, '10:00'),
      items: [{ entitlementId: direitos[0] }],
    });
    const adulta = await agendar(recepcao, {
      patientId: ana.id,
      startsAt: ag.horario(0, '10:30'),
      items: [{ vaccineId: sup.vacinaId }],
    });
    expect((await saldo()).reserved).toBe(2);
    // A falta só depois do horário.
    expectProblem(
      await recepcao.post(`/appointments/${adulta.id}/no-show`, { version: adulta.version }, naUnidade(unidade)),
      409,
      'appointment.invalid_transition',
    );
    for (const a of [crianca, adulta]) {
      const res = await recepcao.post(`/appointments/${a.id}/check-in`, { version: a.version }, naUnidade(unidade));
      expectStatus(res, 200);
      expect(AppointmentDetailSchema.parse(res.body).status).toBe('arrived');
    }
    // Outro lote, que vence antes: chegou depois das reservas (não muda nada para quem já reservou).
    const lote2 = await receberLote(admin, sup, unidade, {
      lote: 'LA2',
      validade: addDays(ag.hoje(), 200),
      doses: 5,
      hoje: ag.hoje(),
    });

    // A vacina a vender vira venda na chegada: confirmada, o direito entra na dose do agendamento, com a reserva.
    const venda = await venderDoses(recepcao, unidade, {
      vacinaId: sup.vacinaId,
      beneficiarioId: ana.id,
      pagadorId: ana.id,
      intent: 'immediate',
    });
    const comVenda = await ver(adulta.id);
    expect(comVenda.items[0]).toMatchObject({
      entitlementId: venda.direitos[0],
      toSell: false,
      reservationState: 'reserved',
      reservation: { lotId: sup.loteId },
    });
    expect((await direito(venda.direitos[0]!)).status).toBe('reserved');

    // Aplicação: o lote reservado vem primeiro e consome a dose reservada.
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
    const aplicar = async (entitlementId: string, lotId: string | null, extra: Record<string, unknown> = {}) => {
      const opcoes = ApplicationOptionsSchema.parse(
        (
          await gerente.get(
            `/applications/options?unitId=${unidade}&entitlementId=${entitlementId}`,
            soUnidade(unidade),
          )
        ).body,
      );
      const res = await gerente.post(
        '/applications',
        {
          unitId: unidade,
          entitlementId,
          lotId: lotId ?? opcoes.lots[0]!.lotId,
          dose: 'D1',
          route: 'intramuscular',
          site: 'left_deltoid',
          screeningVersion: opcoes.screening.version,
          screening: opcoes.screening.questions.map((q) => ({
            questionId: q.id,
            answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
          })),
          ...extra,
        },
        naUnidade(unidade),
      );
      expectStatus(res, 201);
      return opcoes;
    };
    const opcoes = await aplicar(direitos[0]!, null, { guardianId: familia.maeId, site: 'left_vastus_lateralis' });
    expect(opcoes.lots[0]).toMatchObject({ lotId: sup.loteId, reserved: true });
    expect(opcoes.lots.find((l) => l.lotId === lote2)).toMatchObject({ reserved: false });
    const atendida = await ver(crianca.id);
    expect(atendida).toMatchObject({ status: 'completed' });
    expect(atendida.items[0]).toMatchObject({ status: 'applied', reservationState: null });
    expect((await direito(direitos[0]!)).status).toBe('applied');

    // Aplicar em outro lote (com motivo) libera a reserva antes do consumo.
    await aplicar(venda.direitos[0]!, lote2, { lotReason: 'Frasco já aberto deste lote' });
    expect((await ver(adulta.id)).status).toBe('completed');
    const s1 = await saldo();
    expect({ onHand: s1.onHand, reserved: s1.reserved }).toEqual({ onHand: 19, reserved: 0 });
    expect((await saldo(lote2)).onHand).toBe(4);
    const reservas = await inTenant(owner, net.tenantId, (tx) =>
      tx.appointmentReservation.findMany({ orderBy: { createdAt: 'asc' } }),
    );
    expect(reservas.map((r) => r.endReason).sort()).toEqual(['consumed', 'lot_changed']);
    expect(await divergencias(owner, net.tenantId)).toBe(0);
  });

  it('job e WhatsApp simulado: reserva a 7 dias, confirmação da véspera, respostas, oposição, janela, falta e fim do dia', async () => {
    await configurarGrade();
    const { direitos } = await venderDoses(admin, unidade, {
      vacinaId: sup.vacinaId,
      beneficiarioId: familia.filhoId,
      pagadorId: familia.maeId,
      quantidade: 3,
    });
    const [e1, e2, e3] = direitos as [string, string, string];
    const longe = await agendar(recepcao, {
      patientId: ana.id,
      startsAt: ag.horario(10, '09:00'),
      items: [{ vaccineId: sup.vacinaId }],
    });
    expect(longe.items[0]!.reservationState).toBe('waiting');
    const b = await agendar(recepcao, {
      patientId: familia.filhoId,
      startsAt: ag.horario(5, '14:00'),
      items: [{ entitlementId: e1 }],
    });
    const c = await agendar(recepcao, {
      patientId: ana.id,
      startsAt: ag.horario(5, '15:00'),
      items: [{ vaccineId: sup.vacinaId }],
    });
    const chega = await agendar(recepcao, {
      patientId: familia.filhoId,
      startsAt: ag.horario(4, '10:00'),
      items: [{ entitlementId: e2 }],
    });
    const falta = await agendar(recepcao, {
      patientId: familia.filhoId,
      startsAt: ag.horario(4, '11:00'),
      items: [{ entitlementId: e3 }],
    });
    expect(await job()).toMatchObject({ reserved: 0, confirmations: 0, noShows: 0 });

    // Quatro dias depois, 9h: a 6 dias, a dose ganha a reserva; amanhã, a confirmação vai para a fila.
    t.clock.advance(4 * DIA);
    const r1 = await job();
    expect(r1).toMatchObject({ reserved: 1, confirmations: 2, divergences: 0 });
    expect(await fila()).toMatchObject({ sent: 2, failed: 0, cancelled: 0 });
    await voltarRecepcao();
    expect((await ver(longe.id)).items[0]!.reservationState).toBe('reserved');
    const mb = mensagemDe(await ver(b.id), 'appointment_confirmation');
    const mc = mensagemDe(await ver(c.id), 'appointment_confirmation');
    expect(mb).toMatchObject({ status: 'sent', simulated: true, attempts: 1 });
    // A do menor vai para a mãe (responsável legal).
    const recipients = await inTenant(owner, net.tenantId, (tx) =>
      tx.outboundMessage.findMany({
        where: { id: { in: [mb.id, mc.id] } },
        select: { id: true, recipientPersonId: true },
      }),
    );
    expect(recipients.find((m) => m.id === mb.id)!.recipientPersonId).toBe(familia.maeId);

    // Respostas: "Confirmar" confirma; "Preciso remarcar" vai para a lista; "SAIR" digitado registra a oposição.
    expect(
      await responder(respostaWhatsapp({ from: '5582988776655', context: `sim-${mb.id}`, button: 'confirm' })),
    ).toMatchObject({ replies: 1 });
    const mesma = respostaWhatsapp({
      id: 'wamid.REPETIDA',
      from: ana.telefone,
      context: `sim-${mc.id}`,
      button: 'reschedule',
    });
    expect(await responder(mesma)).toMatchObject({ replies: 1 });
    // O WhatsApp reenvia o webhook: a mesma resposta conta uma vez.
    expect(await responder(mesma)).toMatchObject({ replies: 0, ignored: 1 });
    expect(await responder(respostaWhatsapp({ from: ana.telefone, text: ' Sair ' }))).toMatchObject({ replies: 1 });
    expect(await ver(b.id)).toMatchObject({ status: 'confirmed', confirmation: { via: 'whatsapp' } });
    const comPedido = await ver(c.id);
    expect(comPedido.rescheduleRequestedAt).not.toBeNull();
    const lista = await pendencias();
    const itemC = lista.items.find((i) => i.appointment.id === c.id)!;
    expect(itemC.reasons).toEqual(['reschedule_requested']);
    expect(itemC.contact).toMatchObject({ personId: ana.id, relation: 'self', whatsappOptedOut: true });
    expect(lista.messaging).toBe('simulated');
    expect(lista.items.map((i) => i.appointment.id)).not.toContain(b.id);
    const optOut = await inTenant(owner, net.tenantId, (tx) => tx.serviceMessageOptOut.findMany());
    expect(optOut).toEqual([expect.objectContaining({ personId: ana.id, origin: 'whatsapp_reply', createdBy: null })]);

    // Chegada de hoje; cancelamento com aviso que não sai (a pessoa pediu para sair).
    const chegou = await recepcao.post(
      `/appointments/${chega.id}/check-in`,
      { version: chega.version },
      naUnidade(unidade),
    );
    expectStatus(chegou, 200);
    const cancel = await recepcao.post(
      `/appointments/${c.id}/cancel`,
      { version: comPedido.version, reason: 'patient_request' },
      naUnidade(unidade),
    );
    expectStatus(cancel, 200);
    expect(await fila()).toMatchObject({ cancelled: 1, sent: 0 });
    expect(mensagemDe(await ver(c.id), 'appointment_cancelled')).toMatchObject({
      status: 'cancelled',
      errorCode: 'opted_out',
    });

    // 21h: fora da janela, o aviso de remarcação espera as 8h.
    t.clock.advance(12 * HOUR);
    await voltarRecepcao();
    const bAgora = await ver(b.id);
    const remarcado = await recepcao.post(
      `/appointments/${b.id}/reschedule`,
      // Sexta, 21h: a segunda-feira (domingo fecha, M07c).
      { version: bAgora.version, startsAt: ag.horario(3, '09:00') },
      naUnidade(unidade),
    );
    expectStatus(remarcado, 201);
    const b2 = AppointmentDetailSchema.parse(remarcado.body);
    expect(await fila()).toMatchObject({ sent: 0 });
    t.clock.advance(11 * HOUR + 30 * 60_000); // 8h30 do dia seguinte
    expect(await fila()).toMatchObject({ sent: 1 });

    // O job do novo dia: falta de quem não chegou ontem e fim do dia de quem chegou.
    const r2 = await job();
    expect(r2).toMatchObject({ noShows: 1, closed: 1, divergences: 0 });
    await voltarRecepcao();
    expect(await ver(falta.id)).toMatchObject({ status: 'no_show', noShow: { userId: null } });
    expect((await direito(e3)).status).toBe('pending');
    const fechado = await ver(chega.id);
    expect(fechado).toMatchObject({ status: 'completed' });
    expect(fechado.items[0]).toMatchObject({ status: 'released', releasedReason: 'not_applied' });
    expect((await direito(e2)).status).toBe('pending');
    expect(mensagemDe(await ver(b2.id), 'appointment_rescheduled').status).toBe('sent');
    const faltas = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'appointment.no_show' } }),
    );
    expect(faltas.map((f) => [f.actorUserId, f.changes])).toEqual([[null, { releasedDoses: 1, byJob: true }]]);
    expect(await divergencias(owner, net.tenantId)).toBe(0);
  });

  it('cancelamento da venda (regra 8), bloqueio e recolhimento (regra 7) e a entrada de estoque (AG3)', async () => {
    await configurarGrade();
    const venda = await venderDoses(admin, unidade, {
      vacinaId: sup.vacinaId,
      beneficiarioId: ana.id,
      pagadorId: ana.id,
      quantidade: 2,
    });
    const g = await agendar(recepcao, {
      patientId: ana.id,
      startsAt: ag.horario(2, '09:00'),
      items: venda.direitos.map((entitlementId) => ({ entitlementId })),
    });
    expect((await saldo()).reserved).toBe(2);
    const cancelada = await admin.post(
      `/sales/${venda.vendaId}/cancel`,
      { version: venda.versao, reason: 'Desistência da compra' },
      naUnidade(unidade),
    );
    expectStatus(cancelada, 200);
    const gc = await ver(g.id);
    expect(gc).toMatchObject({ status: 'cancelled', cancelled: { reason: 'sale_cancelled' } });
    expect(gc.items.map((i) => i.releasedReason)).toEqual(['sale_cancelled', 'sale_cancelled']);
    expect((await direito(venda.direitos[0]!)).status).toBe('cancelled');
    expect((await saldo()).reserved).toBe(0);

    // O bloqueio prevalece: a reserva cai e a agenda acha outro lote pelo FEFO.
    const { direitos } = await venderDoses(admin, unidade, {
      vacinaId: sup.vacinaId,
      beneficiarioId: familia.filhoId,
      pagadorId: familia.maeId,
    });
    const e = await agendar(recepcao, {
      patientId: familia.filhoId,
      startsAt: ag.horario(2, '10:00'),
      items: [{ entitlementId: direitos[0] }],
    });
    expect(e.items[0]!.reservation?.lotId).toBe(sup.loteId);
    const lote2 = await receberLote(admin, sup, unidade, {
      lote: 'LA2',
      validade: addDays(ag.hoje(), 200),
      doses: 5,
      hoje: ag.hoje(),
    });
    const bloqueio = await admin.post(
      '/stock/blocks',
      { unitId: unidade, lotId: sup.loteId, doses: 9, reason: 'Frascos com o rótulo danificado' },
      naUnidade(unidade),
    );
    expectStatus(bloqueio, 201);
    expect((await ver(e.id)).items[0]!.reservation?.lotId).toBe(lote2);
    expect((await saldo()).reserved).toBe(0);

    // Recolhimento do outro lote: sem lote que valha na data, a dose fica sem reserva e entra no alerta.
    expectStatus(
      await admin.post(
        '/stock/recalls',
        { vaccineId: sup.vacinaId, lotNumber: 'LA2', reason: 'Recolhimento do fabricante' },
        chave(),
      ),
      201,
    );
    const semEstoque = await ver(e.id);
    expect(semEstoque.items[0]).toMatchObject({ reservationState: 'no_stock', reservation: null });
    expect((await direito(direitos[0]!)).status).toBe('scheduled');
    const alertas = StockAlertListSchema.parse(
      (await admin.get(`/stock/alerts?unitId=${unidade}`, soUnidade(unidade))).body,
    );
    expect(alertas.items.find((a) => a.kind === 'appointment_doses_unreserved')).toMatchObject({
      entityType: 'vaccine',
      entityId: sup.vacinaId,
      dueOn: addDays(ag.hoje(), 2),
    });
    expect((await pendencias()).items.find((i) => i.appointment.id === e.id)?.reasons).toContain('no_stock');

    // Entrada de estoque: a dose agendada ganha a reserva na hora.
    const lote3 = await receberLote(admin, sup, unidade, {
      lote: 'LA3',
      validade: addDays(ag.hoje(), 300),
      doses: 3,
      hoje: ag.hoje(),
    });
    expect((await ver(e.id)).items[0]!.reservation?.lotId).toBe(lote3);
    expect((await direito(direitos[0]!)).status).toBe('reserved');
    const liberadas = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'appointment.reservations_released' }, orderBy: { id: 'asc' } }),
    );
    expect(liberadas.map((l) => l.changes)).toEqual([
      { released: 1, reReserved: 1, withoutStock: 0 },
      { released: 1, reReserved: 0, withoutStock: 1 },
    ]);
    expect(await divergencias(owner, net.tenantId)).toBe(0);
  });

  it('lista de pendências (item 9) e o contato da recepção, sem texto livre', async () => {
    await configurarGrade();
    const g1 = await agendar(recepcao, {
      patientId: ana.id,
      startsAt: ag.horario(1, '11:00'),
      items: [{ vaccineId: sup.vacinaId }],
    });
    const semZap = await admin.post(
      '/patients',
      adulto(t.clock.now(), { phones: [{ number: '82 3333-4444', whatsapp: false }] }),
      naUnidade(unidade),
    );
    expectStatus(semZap, 201);
    const g2 = await agendar(recepcao, {
      patientId: (semZap.body as { id: string }).id,
      startsAt: ag.horario(1, '11:30'),
      items: [{ vaccineId: sup.vacinaId }],
    });
    // Antes do envio, a véspera sem WhatsApp já aparece.
    let lista = await pendencias();
    expect(lista.items.map((i) => [i.appointment.id, i.reasons])).toEqual([[g2.id, ['no_whatsapp']]]);
    expect(lista.items[0]!.contact).toMatchObject({
      relation: 'self',
      phones: [{ number: '+558233334444', whatsapp: false }],
    });

    await job();
    expect(await fila()).toMatchObject({ sent: 1, cancelled: 1 });
    lista = await pendencias();
    expect(Object.fromEntries(lista.items.map((i) => [i.appointment.id, i.reasons]))).toEqual({
      [g1.id]: ['no_reply'],
      [g2.id]: ['no_whatsapp'],
    });
    expect(lista.items.find((i) => i.appointment.id === g2.id)!.lastMessage).toMatchObject({
      status: 'cancelled',
      errorCode: 'no_whatsapp',
    });

    // A recepção liga e confirma: sai da lista.
    const contato = await recepcao.post(
      `/appointments/${g1.id}/contacts`,
      { channel: 'phone_call', outcome: 'confirmed' },
      naUnidade(unidade),
    );
    expectStatus(contato, 201);
    expect(AppointmentContactSchema.parse(contato.body)).toMatchObject({
      outcome: 'confirmed',
      contacted: { personId: ana.id, relation: 'self' },
    });
    expect(await ver(g1.id)).toMatchObject({ status: 'confirmed', confirmation: { via: 'phone_call' } });

    // A unidade fecha amanhã: os dois ficam fora do horário.
    const excecao = await gerente.post(
      `/appointment-schedules/${unidade}/exceptions`,
      { date: addDays(ag.hoje(), 1), kind: 'special_hours', start: '14:00', end: '16:00', reason: 'Reunião da equipe' },
      naUnidade(unidade),
    );
    expectStatus(excecao, 201);
    expect(ScheduleExceptionSchema.parse(excecao.body).affectedAppointments).toBe(2);
    lista = await pendencias();
    expect(Object.fromEntries(lista.items.map((i) => [i.appointment.id, i.reasons]))).toEqual({
      [g1.id]: ['outside_schedule'],
      [g2.id]: ['no_whatsapp', 'outside_schedule'],
    });

    // "Cancelou" cancela o horário; "não quer mais mensagens" registra a oposição.
    expectStatus(
      await recepcao.post(
        `/appointments/${g2.id}/contacts`,
        { channel: 'phone_call', outcome: 'cancelled' },
        naUnidade(unidade),
      ),
      201,
    );
    expect(await ver(g2.id)).toMatchObject({ status: 'cancelled', cancelled: { reason: 'patient_request' } });
    expectStatus(
      await recepcao.post(
        `/appointments/${g1.id}/contacts`,
        { channel: 'whatsapp', outcome: 'opted_out' },
        naUnidade(unidade),
      ),
      201,
    );
    const optOut = await inTenant(owner, net.tenantId, (tx) => tx.serviceMessageOptOut.findMany());
    expect(optOut).toEqual([
      expect.objectContaining({ personId: ana.id, origin: 'reception', createdBy: net.reception.id }),
    ]);
    const detalhe = await ver(g1.id);
    expect(detalhe.contacts.map((x) => x.outcome)).toEqual(['opted_out', 'confirmed']);
    expect(JSON.stringify(detalhe)).not.toMatch(/cpf/i);
    // O contato não muda nem se apaga (só inclusão).
    const linha = await inTenant(owner, net.tenantId, (tx) => tx.appointmentContact.findFirstOrThrow());
    await expect(
      inTenant(owner, net.tenantId, (tx) =>
        tx.appointmentContact.update({ where: { id: linha.id }, data: { outcome: 'no_answer' } }),
      ),
    ).rejects.toThrow(/somente inserção/);
  });
  it('A1: com o canal desligado, a confirmação fica na fila e a recepção vê quem ligar hoje e amanhã', async () => {
    await configurarGrade();
    const semZap = await admin.post(
      '/patients',
      adulto(t.clock.now(), { phones: [{ number: '82 3333-4444', whatsapp: false }] }),
      naUnidade(unidade),
    );
    expectStatus(semZap, 201);
    // Como no ar até a contratação do WhatsApp: o canal `disabled` (a fila não roda). A grade e o cadastro ficam no
    // banco; só a Recepção entra de novo na aplicação nova.
    const clock = t.clock;
    await t.close();
    t = await createTestApp({
      clock,
      overrides: [{ provide: MESSAGING_PROVIDER, useValue: new DisabledMessagingProvider() }],
    });
    await voltarRecepcao();
    const amanha = await agendar(recepcao, {
      patientId: ana.id,
      startsAt: ag.horario(1, '11:00'),
      items: [{ vaccineId: sup.vacinaId }],
    });
    const fixo = await agendar(recepcao, {
      patientId: (semZap.body as { id: string }).id,
      startsAt: ag.horario(1, '11:30'),
      items: [{ vaccineId: sup.vacinaId }],
    });
    const depois = await agendar(recepcao, {
      patientId: ana.id,
      startsAt: ag.horario(2, '09:00'),
      items: [{ vaccineId: sup.vacinaId }],
    });

    // Antes do job: os dois de amanhã já aparecem para ligar (o sem WhatsApp também); depois de amanhã, ainda não.
    let lista = await pendencias();
    expect(lista.messaging).toBe('disabled');
    expect(Object.fromEntries(lista.items.map((i) => [i.appointment.id, i.reasons]))).toEqual({
      [amanha.id]: ['confirm_by_phone'],
      [fixo.id]: ['confirm_by_phone'],
    });

    // O job põe a confirmação na fila, que não roda: a mensagem fica parada e a pendência continua.
    expect(await job()).toMatchObject({ confirmations: 2 });
    expect(await fila()).toMatchObject({ tenants: 0, sent: 0, cancelled: 0 });
    expect(mensagemDe(await ver(amanha.id), 'appointment_confirmation')).toMatchObject({
      status: 'queued',
      attempts: 0,
    });
    const filtro = await recepcao.get(
      `/appointments/follow-up?unitId=${unidade}&reason=confirm_by_phone`,
      soUnidade(unidade),
    );
    expectStatus(filtro, 200);
    expect(
      AppointmentFollowUpListSchema.parse(filtro.body)
        .items.map((i) => i.appointment.id)
        .sort(),
    ).toEqual([amanha.id, fixo.id].sort());

    // Ligou e ninguém atendeu: continua na lista, com o último contato à vista.
    expectStatus(
      await recepcao.post(
        `/appointments/${amanha.id}/contacts`,
        { channel: 'phone_call', outcome: 'no_answer' },
        naUnidade(unidade),
      ),
      201,
    );
    lista = await pendencias();
    expect(lista.items.find((i) => i.appointment.id === amanha.id)).toMatchObject({
      reasons: ['confirm_by_phone'],
      lastContact: { outcome: 'no_answer', channel: 'phone_call' },
    });

    // Confirmou pelo telefone: sai da lista.
    expectStatus(
      await recepcao.post(
        `/appointments/${amanha.id}/contacts`,
        { channel: 'phone_call', outcome: 'confirmed' },
        naUnidade(unidade),
      ),
      201,
    );
    expect(await ver(amanha.id)).toMatchObject({ status: 'confirmed', confirmation: { via: 'phone_call' } });
    lista = await pendencias();
    expect(lista.items.map((i) => [i.appointment.id, i.reasons])).toEqual([[fixo.id, ['confirm_by_phone']]]);
    expect(lista.items.some((i) => i.appointment.id === depois.id)).toBe(false);
  });

  it('A5: faltas e ocupação à vista; a falta entra na lista no dia seguinte e sai com outro horário ou com o contato', async () => {
    await configurarGrade();
    const hoje = ag.hoje();
    const faltou = await agendar(recepcao, {
      patientId: ana.id,
      startsAt: ag.horario(0, '10:00'),
      items: [{ vaccineId: sup.vacinaId }],
    });
    const veio = await agendar(recepcao, {
      patientId: familia.maeId,
      startsAt: ag.horario(0, '10:30'),
      items: [{ vaccineId: sup.vacinaId }],
    });
    // A Ana confirmou pelo telefone: conta na taxa de confirmação.
    expectStatus(
      await recepcao.post(
        `/appointments/${faltou.id}/contacts`,
        { channel: 'phone_call', outcome: 'confirmed' },
        naUnidade(unidade),
      ),
      201,
    );
    const ocupacao = async (from: string, to: string) => {
      const res = await recepcao.get(
        `/appointments/occupancy?unitId=${unidade}&from=${from}&to=${to}`,
        soUnidade(unidade),
      );
      expectStatus(res, 200);
      return AppointmentOccupancySchema.parse(res.body);
    };
    // GRADE: 20 horários × 2 vagas por dia.
    expect(await ocupacao(hoje, addDays(hoje, 1))).toEqual({
      unitId: unidade,
      timezone: ag.tz,
      from: hoje,
      to: addDays(hoje, 1),
      configured: true,
      capacity: 80,
      occupied: 2,
      confirmed: 1,
      occupancyRate: 2.5,
      confirmationRate: 50,
      days: [
        { date: hoje, capacity: 40, occupied: 2, confirmed: 1 },
        { date: addDays(hoje, 1), capacity: 40, occupied: 0, confirmed: 0 },
      ],
    });
    expectProblem(
      await recepcao.get(
        `/appointments/occupancy?unitId=${unidade}&from=${hoje}&to=${addDays(hoje, 31)}`,
        soUnidade(unidade),
      ),
      400,
      'validation_failed',
    );

    // 11h: a mãe chegou; a Ana faltou. A falta e a presença continuam ocupando a vaga do dia.
    t.clock.advance(2 * HOUR);
    await voltarRecepcao();
    expectStatus(
      await recepcao.post(`/appointments/${veio.id}/check-in`, { version: veio.version }, naUnidade(unidade)),
      200,
    );
    expectStatus(
      await recepcao.post(
        `/appointments/${faltou.id}/no-show`,
        { version: (await ver(faltou.id)).version },
        naUnidade(unidade),
      ),
      200,
    );
    expect(await ocupacao(hoje, hoje)).toMatchObject({ occupied: 2, confirmed: 1, confirmationRate: 50 });
    // A falta de hoje só entra na lista amanhã.
    expect((await pendencias()).items.some((i) => i.appointment.id === faltou.id)).toBe(false);

    // Ao agendar: as faltas da pessoa em 12 meses. A leitura vai para a auditoria, sem a contagem.
    const presenca = async (patientId: string) => {
      const res = await recepcao.get(
        `/appointments/attendance?unitId=${unidade}&patientId=${patientId}`,
        soUnidade(unidade),
      );
      expectStatus(res, 200);
      return AppointmentPatientAttendanceSchema.parse(res.body);
    };
    expect(await presenca(ana.id)).toEqual({
      patientId: ana.id,
      since: addDays(hoje, -365),
      noShows: 1,
      attended: 0,
      lastNoShowOn: hoje,
    });
    expect(await presenca(familia.maeId)).toMatchObject({ noShows: 0, attended: 1, lastNoShowOn: null });
    expectProblem(
      await recepcao.get(
        `/appointments/attendance?unitId=${unidade}&patientId=00000000-0000-4000-8000-000000000000`,
        soUnidade(unidade),
      ),
      404,
      'resource.not_found',
    );
    const leituras = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { action: 'appointment.attendance_viewed' },
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      }),
    );
    expect(leituras.map((e) => [e.entityId, e.changes, e.entityLabel])).toEqual([
      [ana.id, {}, null],
      [familia.maeId, {}, null],
    ]);

    // Amanhã: "Faltou: remarcar", com as faltas da pessoa à vista.
    t.clock.advance(DIA);
    await voltarRecepcao();
    const naLista = async () => (await pendencias()).items.find((i) => i.appointment.id === faltou.id);
    let lista = await pendencias();
    expect(lista.noShowFrom).toBe(addDays(hoje, -6));
    expect(lista.items.find((i) => i.appointment.id === faltou.id)).toMatchObject({
      reasons: ['no_show'],
      appointment: { status: 'no_show', date: hoje },
      attendance: { noShows: 1, attended: 0, lastNoShowOn: hoje },
    });
    const filtro = await recepcao.get(`/appointments/follow-up?unitId=${unidade}&reason=no_show`, soUnidade(unidade));
    expectStatus(filtro, 200);
    expect(AppointmentFollowUpListSchema.parse(filtro.body).items.map((i) => i.appointment.id)).toEqual([faltou.id]);

    // Sobre a falta não há o que confirmar. "Não atendeu" a mantém na lista, com o último contato.
    expectProblem(
      await recepcao.post(
        `/appointments/${faltou.id}/contacts`,
        { channel: 'phone_call', outcome: 'confirmed' },
        naUnidade(unidade),
      ),
      409,
      'appointment.invalid_transition',
    );
    expectStatus(
      await recepcao.post(
        `/appointments/${faltou.id}/contacts`,
        { channel: 'phone_call', outcome: 'no_answer' },
        naUnidade(unidade),
      ),
      201,
    );
    expect(await naLista()).toMatchObject({ reasons: ['no_show'], lastContact: { outcome: 'no_answer' } });

    // Agendou de novo: sai da lista. Cancelado o horário novo, a falta volta.
    const novo = await agendar(recepcao, {
      patientId: ana.id,
      startsAt: ag.horario(2, '09:00'),
      items: [{ vaccineId: sup.vacinaId }],
    });
    expect(await naLista()).toBeUndefined();
    expectStatus(
      await recepcao.post(
        `/appointments/${novo.id}/cancel`,
        { version: novo.version, reason: 'patient_request' },
        naUnidade(unidade),
      ),
      200,
    );
    expect(await naLista()).toBeDefined();

    // "Não quer remarcar" (o código `cancelled`) tira da lista sem mudar o horário que faltou.
    expectStatus(
      await recepcao.post(
        `/appointments/${faltou.id}/contacts`,
        { channel: 'whatsapp', outcome: 'cancelled' },
        naUnidade(unidade),
      ),
      201,
    );
    expect(await ver(faltou.id)).toMatchObject({ status: 'no_show', cancelled: null });
    lista = await pendencias();
    expect(lista.items.some((i) => i.appointment.id === faltou.id)).toBe(false);
    expect(JSON.stringify(lista)).not.toMatch(/cpf/i);
  });

  it('A2: propõe as doses seguintes do esquema na grade e agenda todas de uma vez, numa transação', async () => {
    await configurarGrade();
    // A vacina do teste entra na linha do HPV: a pessoa adulta (35 anos) toma 3 doses (0, 1 e 6 meses).
    const vacina = await admin.get(`/vaccines/${sup.vacinaId}`);
    expectStatus(vacina, 200);
    expectStatus(
      await admin.patch(
        `/vaccines/${sup.vacinaId}`,
        { version: (vacina.body as { version: number }).version, cardGroup: 'hpv' },
        chave(),
      ),
      200,
    );
    const venda = await venderDoses(admin, unidade, {
      vacinaId: sup.vacinaId,
      beneficiarioId: ana.id,
      pagadorId: ana.id,
      quantidade: 3,
    });
    const [d1, d2, d3] = venda.direitos as [string, string, string];
    const origem = await agendar(recepcao, {
      patientId: ana.id,
      startsAt: ag.horario(1, '09:00'),
      items: [{ entitlementId: d1 }],
    });
    const proposta = async (id = origem.id) => {
      const res = await recepcao.get(`/appointments/${id}/series`, soUnidade(unidade));
      expectStatus(res, 200);
      return AppointmentSeriesPlanSchema.parse(res.body);
    };
    const criar = (corpo: object, id = origem.id) =>
      recepcao.post(`/appointments/${id}/series`, corpo, naUnidade(unidade));

    // A proposta: a 2ª dose um mês depois, no mesmo horário; a 3ª passa do limite da agenda (60 dias).
    const dia2 = addToDate(origem.date, { m: 1 });
    let plano = await proposta();
    expect(plano).toMatchObject({
      appointmentId: origem.id,
      unitId: unidade,
      evaluatedOn: ag.hoje(),
      horizon: addDays(ag.hoje(), 60),
      unavailable: null,
    });
    expect(plano.items).toHaveLength(2);
    expect(plano.items[0]).toMatchObject({
      sourceItemId: origem.items[0]!.id,
      vaccine: { id: sup.vacinaId },
      group: 'hpv',
      dose: 'D2',
      basis: 'schedule',
      dueFrom: dia2,
      state: 'proposed',
      date: dia2,
      time: '09:00',
      available: 2,
      entitlementId: d2,
      package: null,
    });
    expect(plano.items[1]).toMatchObject({
      dose: 'D3',
      dueFrom: addToDate(dia2, { m: 5 }),
      state: 'beyond_horizon',
      startsAt: null,
      entitlementId: d3,
    });
    // Leitura auditada, sem nada da pessoa no registro.
    const leituras = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'appointment.series_plan_viewed' } }),
    );
    expect(leituras).toHaveLength(1);
    expect(leituras[0]).toMatchObject({ entityType: 'appointment', entityId: origem.id, changes: {} });

    // O dia fechado empurra a dose para o próximo dia aberto; com o horário cheio, vai para o mais perto.
    expectStatus(
      await gerente.post(
        `/appointment-schedules/${unidade}/exceptions`,
        { date: dia2, kind: 'closed', reason: 'Feriado municipal' },
        naUnidade(unidade),
      ),
      201,
    );
    const dia3 = addDays(dia2, 1);
    for (const pessoa of [familia.maeId, familia.filhoId]) {
      await agendar(recepcao, {
        patientId: pessoa,
        startsAt: instantOf(dia3, '09:00', ag.tz).toISOString(),
        items: [{ vaccineId: sup.vacinaId }],
      });
    }
    plano = await proposta();
    expect(plano.items[0]).toMatchObject({ dueFrom: dia2, date: dia3, time: '08:30', available: 2 });
    expect(plano.items[1]).toMatchObject({ dueFrom: addToDate(dia3, { m: 5 }), state: 'beyond_horizon' });

    // O horário antes do agendamento de origem é recusado, apontando o item da lista.
    const antes = expectProblem(
      await criar({ appointments: [{ startsAt: ag.horario(1, '08:00'), items: [{ entitlementId: d2 }] }] }),
      400,
      'validation_failed',
    );
    expect(antes.errors?.[0]?.path).toBe('appointments.0.startsAt');

    // Agenda o que foi proposto (a 3ª, sem horário, fica de fora).
    const entradas = seriesEntries(plano.items);
    expect(entradas).toHaveLength(1);
    const criado = await criar({ appointments: entradas });
    expectStatus(criado, 201);
    const [segunda] = AppointmentSeriesCreatedSchema.parse(criado.body).items;
    expect(segunda).toMatchObject({ date: dia3, time: '08:30', status: 'scheduled', patient: { id: ana.id } });
    expect(segunda!.items[0]).toMatchObject({ entitlementId: d2, reservationState: 'waiting' });
    expect(await direito(d2)).toMatchObject({ status: 'scheduled' });
    const criados = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'appointment.created', entityId: segunda!.id } }),
    );
    expect(criados[0]?.changes).toMatchObject({ date: dia3, time: '08:30', items: 1, seriesOf: origem.id });

    // A dose que já tem horário não volta: a proposta segue para a 3ª, depois da 2ª agendada.
    plano = await proposta();
    expect(plano.items).toHaveLength(1);
    expect(plano.items[0]).toMatchObject({ dose: 'D3', dueFrom: addToDate(dia3, { m: 5 }), entitlementId: d3 });

    // Tudo ou nada: a 2ª entrada usa a dose já agendada, e a 1ª (válida) também não fica.
    const total = () => inTenant(owner, net.tenantId, (tx) => tx.appointment.count({ where: { patientId: ana.id } }));
    const antesDoErro = await total();
    const erro = expectProblem(
      await criar({
        appointments: [
          { startsAt: ag.horario(10, '10:00'), items: [{ vaccineId: sup.vacinaId }] },
          { startsAt: ag.horario(12, '10:00'), items: [{ entitlementId: d2 }] },
        ],
      }),
      409,
      'appointment.entitlement_unavailable',
    );
    expect(erro.errors?.[0]?.path).toBe('appointments.1.items.0.entitlementId');
    expect(await total()).toBe(antesDoErro);

    // O agendamento cancelado não tem proposta; cancelado o da 2ª, a 2ª volta à proposta da origem.
    expectStatus(
      await recepcao.post(
        `/appointments/${segunda!.id}/cancel`,
        { version: segunda!.version, reason: 'patient_request' },
        naUnidade(unidade),
      ),
      200,
    );
    expectProblem(
      await recepcao.get(`/appointments/${segunda!.id}/series`, soUnidade(unidade)),
      409,
      'appointment.invalid_transition',
    );
    plano = await proposta();
    expect(plano.items.map((i) => [i.dose, i.entitlementId])).toEqual([
      ['D2', d2],
      ['D3', d3],
    ]);

    // Sem a data de nascimento, a situação vacinal não se calcula, e a dose avulsa não tem proposta.
    await inTenant(owner, net.tenantId, (tx) =>
      tx.patient.update({ where: { id: ana.id }, data: { birthDate: null, version: { increment: 1 } } }),
    );
    plano = await proposta();
    expect(plano).toMatchObject({ unavailable: 'no_birth_date', items: [] });
    // Agendamento inexistente: 404.
    expectProblem(
      await recepcao.get('/appointments/00000000-0000-4000-8000-000000000000/series', soUnidade(unidade)),
      404,
      'resource.not_found',
    );
  });

  it('A2: a dose de pacote segue pelo intervalo do pacote quando a situação vacinal não se calcula', async () => {
    await configurarGrade();
    const pacotes = await semearPacotes(admin, 'A');
    for (const [itemKind, itemId, price] of [
      ['vaccine', pacotes.vacinaId, '120.00'],
      ['package', pacotes.pacoteId, '200.00'],
    ] as const) {
      expectStatus(await admin.post('/sale-prices', { itemKind, itemId, unitId: null, price }, chave()), 201);
    }
    const rascunho = await admin.post(
      '/sales',
      {
        unitId: unidade,
        payerPersonId: ana.id,
        items: [{ itemKind: 'package', itemId: pacotes.pacoteId, beneficiaryPersonId: ana.id, quantity: 1 }],
      },
      naUnidade(unidade),
    );
    expectStatus(rascunho, 201);
    const { id: vendaId, version } = rascunho.body as { id: string; version: number };
    expectStatus(await admin.post(`/sales/${vendaId}/confirm`, { version }, naUnidade(unidade)), 200);
    const lista = await admin.get(`/dose-entitlements?unitId=${unidade}&saleId=${vendaId}`, soUnidade(unidade));
    expectStatus(lista, 200);
    const [p1, p2] = (lista.body as { items: { id: string; doseIndex: number }[] }).items
      .sort((a, b) => a.doseIndex - b.doseIndex)
      .map((d) => d.id) as [string, string];
    const origem = await agendar(recepcao, {
      patientId: ana.id,
      startsAt: ag.horario(1, '10:00'),
      items: [{ entitlementId: p1 }],
    });
    const proposta = async () => {
      const res = await recepcao.get(`/appointments/${origem.id}/series`, soUnidade(unidade));
      expectStatus(res, 200);
      return AppointmentSeriesPlanSchema.parse(res.body);
    };
    // Com a data de nascimento, vale o calendário: a gripe do adulto é anual, e a dose anual não entra no esquema.
    expect((await proposta()).items).toEqual([]);
    // Sem ela, a 2ª dose do pacote segue pelo intervalo sugerido (30 dias), paga pelo pacote.
    await inTenant(owner, net.tenantId, (tx) =>
      tx.patient.update({ where: { id: ana.id }, data: { birthDate: null, version: { increment: 1 } } }),
    );
    const plano = await proposta();
    expect(plano.unavailable).toBe('no_birth_date');
    expect(plano.items).toHaveLength(1);
    expect(plano.items[0]).toMatchObject({
      group: 'influenza',
      dose: null,
      basis: 'package',
      dueFrom: addDays(origem.date, 30),
      state: 'proposed',
      date: addDays(origem.date, 30),
      time: '10:00',
      entitlementId: p2,
      package: { packageId: pacotes.pacoteId, packageName: pacotes.pacoteNome },
    });
    const criado = await recepcao.post(
      `/appointments/${origem.id}/series`,
      { appointments: seriesEntries(plano.items) },
      naUnidade(unidade),
    );
    expectStatus(criado, 201);
    const [segunda] = AppointmentSeriesCreatedSchema.parse(criado.body).items;
    expect(segunda!.items[0]).toMatchObject({
      entitlementId: p2,
      package: { packageId: pacotes.pacoteId, packageName: pacotes.pacoteNome },
    });
  });

  it('próximas doses (0.13.2): a Recepção vê a próxima dose de cada esquema, sem o histórico, com leitura auditada', async () => {
    // A vacina do teste entra na linha da gripe do cartão (pelo catálogo, como o administrador faz).
    const vacina = await admin.get(`/vaccines/${sup.vacinaId}`);
    expectStatus(vacina, 200);
    expectStatus(
      await admin.patch(
        `/vaccines/${sup.vacinaId}`,
        { version: (vacina.body as { version: number }).version, cardGroup: 'influenza' },
        chave(),
      ),
      200,
    );
    const res = await recepcao.get(
      `/appointments/next-doses?unitId=${unidade}&patientId=${ana.id}`,
      soUnidade(unidade),
    );
    expectStatus(res, 200);
    const doses = AppointmentNextDosesSchema.parse(res.body);
    expect(doses.patientId).toBe(ana.id);
    expect(doses.evaluatedOn).toBe(ag.hoje());
    expect(doses.unavailable).toBeNull();
    const gripe = doses.items.find((i) => i.group === 'influenza');
    expect(gripe).toMatchObject({ dose: 'DA', status: 'due' });
    expect(gripe!.dueFrom <= ag.hoje()).toBe(true);
    expect(gripe!.vaccineIds).toContain(sup.vacinaId);
    // Só a próxima dose: nada do histórico do cartão, nem dados da pessoa.
    expect(Object.keys(res.body as object).sort()).toEqual(['evaluatedOn', 'items', 'patientId', 'unavailable']);
    expect(JSON.stringify(res.body)).not.toMatch(/applications|externalDoses|cpf|birthDate|name/i);
    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'appointment.next_doses_viewed' } }),
    );
    expect(eventos).toHaveLength(1);
    expect(eventos[0]).toMatchObject({
      entityType: 'patient',
      entityId: ana.id,
      changes: { results: doses.items.length },
    });
    // Pessoa inexistente: 404.
    expectProblem(
      await recepcao.get(
        `/appointments/next-doses?unitId=${unidade}&patientId=00000000-0000-4000-8000-000000000000`,
        soUnidade(unidade),
      ),
      404,
      'resource.not_found',
    );
  });

  it('rede suspensa no meio da rodada: o job da agenda e a fila de mensagens não mexem nela; voltam na reativação', async () => {
    await configurarGrade();
    const { direitos } = await venderDoses(admin, unidade, {
      vacinaId: sup.vacinaId,
      beneficiarioId: familia.filhoId,
      pagadorId: familia.maeId,
      quantidade: 2,
    });
    const b = await agendar(recepcao, {
      patientId: familia.filhoId,
      startsAt: ag.horario(5, '14:00'),
      items: [{ entitlementId: direitos[0]! }],
    });
    // A 10 dias (ganha a reserva quando chegar a 6) e amanhã (vira falta quando o dia passar).
    const longe = await agendar(recepcao, {
      patientId: ana.id,
      startsAt: ag.horario(10, '09:00'),
      items: [{ vaccineId: sup.vacinaId }],
    });
    const passado = await agendar(recepcao, {
      patientId: familia.filhoId,
      startsAt: ag.horario(1, '10:00'),
      items: [{ entitlementId: direitos[1]! }],
    });
    const situacao = () =>
      inTenant(owner, net.tenantId, (tx) =>
        tx.appointment.findMany({
          where: { id: { in: [longe.id, passado.id] } },
          select: { id: true, status: true },
        }),
      ).then((rows) => Object.fromEntries(rows.map((r) => [r.id === longe.id ? 'longe' : 'passado', r.status])));
    const [row] = await owner.$queryRaw<{ slug: string }[]>`SELECT slug FROM tenants WHERE id = ${net.tenantId}::uuid`;
    const slug = row!.slug;
    const operator = 'Operador Fictício da Plataforma';
    const suspender = () =>
      suspendTenant(owner, { slug, reason: 'Suspensão fictícia do teste', operator }, t.clock.now());
    const eventos = () =>
      inTenant(owner, net.tenantId, async (tx) => {
        const messages = await tx.outboundMessage.findMany({ where: { appointmentId: b.id }, select: { id: true } });
        const events = await tx.outboundMessageEvent.findMany({
          where: { messageId: { in: messages.map((m) => m.id) } },
          select: { kind: true },
          // O relógio do teste está parado: o id (uuidv7) desempata pela ordem real de inclusão.
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
        return { messages: messages.length, events: events.map((e) => e.kind) };
      });

    // Na véspera, a confirmação iria para a fila. A lista da rodada foi lida antes da suspensão e ainda traz a rede.
    t.clock.advance(4 * DIA);
    await suspender();
    const lista = vi.spyOn(t.app.get(JobTenantsService), 'activeTenantIds').mockResolvedValue([net.tenantId]);
    try {
      expect(await job()).toMatchObject({ tenants: 1, reserved: 0, confirmations: 0, noShows: 0 });
      expect(await fila()).toMatchObject({ tenants: 1, sent: 0 });
    } finally {
      lista.mockRestore();
    }
    expect(await eventos()).toEqual({ messages: 0, events: [] });
    expect(await situacao()).toEqual({ longe: 'scheduled', passado: 'scheduled' });

    // Reativada, o job reserva, marca a falta e põe a confirmação na fila. Com a lista velha de novo, a fila não reserva a mensagem.
    await reactivateTenant(owner, { slug, operator });
    expect(await job()).toMatchObject({ reserved: 1, noShows: 1, confirmations: 1 });
    expect(await situacao()).toEqual({ longe: 'scheduled', passado: 'no_show' });
    await suspender();
    const listaDeNovo = vi.spyOn(t.app.get(JobTenantsService), 'activeTenantIds').mockResolvedValue([net.tenantId]);
    try {
      expect(await fila()).toMatchObject({ tenants: 1, sent: 0 });
    } finally {
      listaDeNovo.mockRestore();
    }
    expect(await eventos()).toEqual({ messages: 1, events: [] });
    await reactivateTenant(owner, { slug, operator });

    // A rede é suspensa depois da reserva da mensagem: ela não sai.
    const queue = t.app.get(MessageQueueService);
    const internals = queue as unknown as { claim: (...args: unknown[]) => Promise<unknown[]> };
    const claim = internals.claim.bind(queue);
    const reserva = vi.spyOn(internals, 'claim').mockImplementation(async (...args: unknown[]) => {
      const claimed = await claim(...args);
      await suspender();
      return claimed;
    });
    try {
      expect(await fila()).toMatchObject({ sent: 0, failed: 0 });
    } finally {
      reserva.mockRestore();
    }
    expect(await eventos()).toEqual({ messages: 1, events: ['attempt'] });

    // Reativada de novo, a tentativa reservada vence e a mensagem sai.
    await reactivateTenant(owner, { slug, operator });
    t.clock.advance(11 * 60_000);
    expect(await fila()).toMatchObject({ sent: 1 });
    expect(await eventos()).toEqual({ messages: 1, events: ['attempt', 'attempt', 'sent'] });

    // Rede suspensa: a resposta do paciente é um fato de fora (a mensagem já tinha saído) e vale, como a oposição.
    await suspender();
    const [mensagem] = await inTenant(owner, net.tenantId, (tx) =>
      tx.outboundMessage.findMany({ where: { appointmentId: b.id }, select: { id: true, recipientPersonId: true } }),
    );
    expect(
      await responder(respostaWhatsapp({ from: '5582988776655', context: `sim-${mensagem!.id}`, button: 'confirm' })),
    ).toMatchObject({ replies: 1 });
    expect(
      await responder(respostaWhatsapp({ from: '5582988776655', context: `sim-${mensagem!.id}`, text: 'SAIR' })),
    ).toMatchObject({ replies: 1 });
    const depois = await inTenant(owner, net.tenantId, async (tx) => ({
      appointment: await tx.appointment.findUniqueOrThrow({ where: { id: b.id }, select: { status: true } }),
      optOuts: await tx.serviceMessageOptOut.count({
        where: { personId: mensagem!.recipientPersonId, channel: 'whatsapp', endedAt: null },
      }),
    }));
    expect(depois).toEqual({ appointment: { status: 'confirmed' }, optOuts: 1 });
    expect((await eventos()).events).toEqual(['attempt', 'attempt', 'sent', 'reply', 'reply']);
    await reactivateTenant(owner, { slug, operator });
  });
});
