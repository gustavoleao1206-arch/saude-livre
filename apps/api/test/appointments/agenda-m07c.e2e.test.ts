import {
  AgendaSchema,
  agendaSummaryOf,
  AppointmentAvailabilitySchema,
  AppointmentDetailSchema,
  AppointmentNextAvailableSchema,
  AppointmentQueueSchema,
  AppointmentVaccineOptionsSchema,
  addDays,
  holidaysOf,
  instantOf,
  UnitScheduleSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
import { type Agenda, agendaDe, divergencias, GRADE, naUnidade, relogioDaAgenda, soUnidade } from './support.js';

const MINUTO = 60_000;

/**
 * M07c (ADR-0044): a agenda automática (padrão da rede, domingo e feriados), o encaixe, a demanda espontânea e a fila
 * pela API. O relógio começa numa segunda-feira, 9h em Maceió, sem feriado nas 5 semanas seguintes.
 */
describe('M07c: agenda automática, encaixe e fila (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let recepcao: TestBrowser;
  let unidade: string;
  let familia: Familia;
  let sup: Suprimentos;
  let ana: string;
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
    ana = await pessoaNova();
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses, ...recepcao.responses]);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  async function pessoaNova(): Promise<string> {
    const res = await admin.post('/patients', adulto(t.clock.now()), naUnidade(unidade));
    expectStatus(res, 201);
    return (res.body as { id: string }).id;
  }
  const agenda = async (nav: TestBrowser, query: string) => {
    const res = await nav.get(`/appointments/agenda?${query}`, soUnidade(unidade));
    expectStatus(res, 200);
    return AgendaSchema.parse(res.body);
  };
  const fila = async (nav: TestBrowser = recepcao) => {
    const res = await nav.get(`/appointments/queue?unitId=${unidade}`, soUnidade(unidade));
    expectStatus(res, 200);
    return AppointmentQueueSchema.parse(res.body);
  };
  const encaixar = async (nav: TestBrowser, corpo: Record<string, unknown>, status = 201) => {
    const res = await nav.post(
      '/appointments/fit-in',
      { unitId: unidade, items: [{ vaccineId: sup.vacinaId }], ...corpo },
      naUnidade(unidade),
    );
    expectStatus(res, status);
    return AppointmentDetailSchema.parse(res.body);
  };
  const agendar = async (nav: TestBrowser, patientId: string, startsAt: string) =>
    nav.post(
      '/appointments',
      { unitId: unidade, patientId, startsAt, items: [{ vaccineId: sup.vacinaId }] },
      naUnidade(unidade),
    );

  it('sem grade, o padrão da rede: 20 horários de segunda a sexta, 8 no sábado, domingo fechado (108 na semana)', async () => {
    const semana = await agenda(recepcao, `unitId=${unidade}&from=${ag.hoje()}&to=${addDays(ag.hoje(), 6)}`);
    expect(semana.units).toEqual([
      expect.objectContaining({
        id: unidade,
        scheduleSource: 'network',
        slotMinutes: 30,
        capacityPerSlot: 1,
        municipalHolidays: true,
      }),
    ]);
    expect(semana.days.map((d) => d.capacity)).toEqual([20, 20, 20, 20, 20, 8, 0]);
    expect(semana.days.reduce((n, d) => n + d.capacity, 0)).toBe(108);
    expect(semana.days[6]).toMatchObject({ closedReason: 'sunday', holiday: null, available: 0, slots: [] });
    expect(semana.days[5]!.slots!.map((s) => s.time).at(-1)).toBe('11:30');
    // Hoje, 9h: 08h00, 08h30 e 09h00 já passaram.
    expect(semana.days[0]).toMatchObject({ closedReason: null, available: 17 });
    expect(semana.entries).toEqual([]);
    // O mês vem sem os horários (só contagens).
    const mes = await agenda(recepcao, `unitId=${unidade}&from=${ag.hoje()}&to=${addDays(ag.hoje(), 30)}`);
    expect(mes.days.every((d) => d.slots === null)).toBe(true);
    // Período acima de 42 dias: recusado.
    expectProblem(
      await recepcao.get(`/appointments/agenda?unitId=${unidade}&from=${ag.hoje()}&to=${addDays(ag.hoje(), 42)}`),
      400,
      'validation_failed',
    );
    // Sem unidade: todas as unidades em que a pessoa vê a agenda (a Recepção, uma; o Gerente, duas; o Admin, a rede).
    expect((await agenda(recepcao, `from=${ag.hoje()}&to=${ag.hoje()}`)).units).toHaveLength(1);
    expect((await agenda(gerente, `from=${ag.hoje()}&to=${ag.hoje()}`)).units).toHaveLength(2);
    expect((await agenda(admin, `from=${ag.hoje()}&to=${ag.hoje()}`)).units.length).toBeGreaterThanOrEqual(4);

    // Agenda no padrão da rede sem cadastrar nada; 1 vaga por horário; domingo, não.
    expectStatus(await agendar(recepcao, ana, ag.horario(1, '08:00')), 201);
    expectProblem(await agendar(recepcao, familia.maeId, ag.horario(1, '08:00')), 409, 'appointment.slot_full');
    expectProblem(await agendar(recepcao, ana, ag.horario(6, '09:00')), 409, 'appointment.slot_unavailable');
    expectProblem(await agendar(recepcao, ana, ag.horario(5, '12:00')), 409, 'appointment.slot_unavailable');
    expectStatus(await agendar(recepcao, familia.maeId, ag.horario(5, '11:30')), 201);
    const depois = await agenda(
      recepcao,
      `unitId=${unidade}&from=${addDays(ag.hoje(), 1)}&to=${addDays(ag.hoje(), 1)}`,
    );
    expect(depois.days[0]).toMatchObject({ capacity: 20, occupied: 1, available: 19 });
    expect(depois.entries).toEqual([
      expect.objectContaining({ kind: 'scheduled', slotted: true, status: 'scheduled', time: '08:00' }),
    ]);
    // O cartão da agenda não leva CPF nem telefone.
    expect(JSON.stringify(depois.entries)).not.toMatch(/cpf|phone|telefone/i);
  });

  it('feriado fecha com o nome; a grade própria é exceção (domingo continua fechado) e volta ao padrão da rede', async () => {
    const hoje = ag.hoje();
    const ano = Number(hoje.slice(0, 4));
    const feriado = [
      ...holidaysOf(ano, { uf: 'AL', city: 'Maceió' }),
      ...holidaysOf(ano + 1, { uf: 'AL', city: 'Maceió' }),
    ]
      .filter((h) => h.date > addDays(hoje, 35) && h.date <= addDays(hoje, 300))
      .find((h) => new Date(`${h.date}T12:00:00Z`).getUTCDay() !== 0)!;
    expect(feriado).toBeDefined();
    const dia = (await agenda(recepcao, `unitId=${unidade}&from=${feriado.date}&to=${feriado.date}`)).days[0]!;
    expect(dia).toMatchObject({ closedReason: 'holiday', capacity: 0, available: 0, slots: [] });
    expect(dia.holiday).toMatchObject({ date: feriado.date, name: feriado.name });
    expect(dia.holiday!.source).toMatch(/Lei|Decreto/);
    const livre = AppointmentAvailabilitySchema.parse(
      (await recepcao.get(`/appointments/availability?unitId=${unidade}&date=${feriado.date}`, soUnidade(unidade)))
        .body,
    );
    expect(livre).toMatchObject({ closedReason: 'holiday', slots: [] });
    expectProblem(
      await agendar(recepcao, ana, instantOf(feriado.date, '09:00', ag.tz).toISOString()),
      409,
      'appointment.slot_unavailable',
    );

    // A grade própria (todos os dias, 2 vagas) vale só onde a regra deixa: domingo e feriado continuam fechados.
    const propria = await gerente.put(`/appointment-schedules/${unidade}`, GRADE, soUnidade(unidade));
    expectStatus(propria, 200);
    const grade = UnitScheduleSchema.parse(propria.body);
    const semana = await agenda(recepcao, `unitId=${unidade}&from=${hoje}&to=${addDays(hoje, 6)}`);
    expect(semana.units[0]).toMatchObject({ scheduleSource: 'unit', capacityPerSlot: 2 });
    expect(semana.days.map((d) => d.capacity)).toEqual([40, 40, 40, 40, 40, 40, 0]);
    expectProblem(await agendar(recepcao, ana, ag.horario(6, '09:00')), 409, 'appointment.slot_unavailable');
    // Duas vagas no horário, mas a mesma pessoa não ocupa as duas.
    expectStatus(await agendar(recepcao, ana, ag.horario(2, '10:00')), 201);
    expectProblem(await agendar(gerente, ana, ag.horario(2, '10:00')), 409, 'appointment.patient_conflict');

    // Voltar ao padrão: só quem cuida da grade; versão velha, conflito.
    expectProblem(
      await recepcao.post(`/appointment-schedules/${unidade}/reset`, { version: grade.version }, soUnidade(unidade)),
      403,
      'access.forbidden',
    );
    expectProblem(
      await gerente.post(`/appointment-schedules/${unidade}/reset`, { version: grade.version + 1 }, soUnidade(unidade)),
      409,
      'resource.version_conflict',
    );
    const reset = await gerente.post(
      `/appointment-schedules/${unidade}/reset`,
      { version: grade.version },
      soUnidade(unidade),
    );
    expectStatus(reset, 200);
    expect(UnitScheduleSchema.parse(reset.body)).toMatchObject({ configured: false, capacityPerSlot: 1 });
    expect((await agenda(recepcao, `unitId=${unidade}&from=${hoje}&to=${hoje}`)).units[0]!.scheduleSource).toBe(
      'network',
    );
    // O horário já agendado fica (nada é cancelado sozinho).
    const ficou = await agenda(recepcao, `unitId=${unidade}&from=${addDays(hoje, 2)}&to=${addDays(hoje, 2)}`);
    expect(ficou.entries).toHaveLength(1);
    const auditoria = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'appointment.schedule_reset' } }),
    );
    expect(auditoria).toHaveLength(1);
  });

  it('dois funcionários no mesmo horário de 1 vaga: só um agenda', async () => {
    const outra = await pessoaNova();
    const horario = ag.horario(1, '10:00');
    const [r1, r2] = await Promise.all([agendar(recepcao, ana, horario), agendar(gerente, outra, horario)]);
    expect([r1.status, r2.status].sort()).toEqual([201, 409]);
    const recusa = r1.status === 409 ? r1 : r2;
    expect((recusa.body as { code: string }).code).toBe('appointment.slot_full');
  });

  it('próximo horário disponível: o primeiro, o mesmo dia, o dia seguinte e as outras unidades', async () => {
    const proximo = async (query = '') => {
      const res = await gerente.get(`/appointments/next-available?unitId=${unidade}${query}`, soUnidade(unidade));
      expectStatus(res, 200);
      return AppointmentNextAvailableSchema.parse(res.body);
    };
    const agora = await proximo();
    expect(agora).toMatchObject({ openNow: true, first: { time: '09:30', date: ag.hoje(), available: 1 } });
    expect(agora.sameDay.map((s) => s.time)).toEqual(['10:00', '10:30', '11:00', '11:30']);
    expect(agora.nextDay).toMatchObject({ date: addDays(ag.hoje(), 1), time: '08:00' });
    // O Gerente também agenda no Recife.
    expect(agora.otherUnits).toHaveLength(1);
    expect(agora.otherUnits[0]!.unitId).not.toBe(unidade);
    expectStatus(await agendar(gerente, ana, ag.horario(0, '09:30')), 201);
    expect((await proximo()).first).toMatchObject({ time: '10:00' });
    // A partir de sábado, 11h: o último horário do sábado e depois a segunda (o domingo fecha).
    const sabado = await proximo(`&after=${encodeURIComponent(ag.horario(5, '11:00'))}`);
    expect(sabado.first).toMatchObject({ date: addDays(ag.hoje(), 5), time: '11:00' });
    expect(sabado.sameDay.map((s) => s.time)).toEqual(['11:30']);
    expect(sabado.nextDay).toMatchObject({ date: addDays(ag.hoje(), 7), time: '08:00' });
  });

  it('encaixe no horário livre, extraordinário (com quem autoriza) e demanda espontânea; a fila e as ações', async () => {
    const papeis = await systemRoleIds(owner, net.tenantId);
    const novo = await createUser(
      t,
      admin,
      { memberships: [{ roleId: papeis.vaccinator, unitId: unidade }] },
      { login: true },
    );
    const aplicador = novo.browser!;
    const mae = familia.maeId;
    const filho = familia.filhoId;
    const avulsa = await pessoaNova();

    // 9h00: o horário das 9h está em andamento e livre: o encaixe fica nele, com a chegada registrada.
    const a = await encaixar(recepcao, { patientId: ana, mode: 'slot' });
    expect(a).toMatchObject({
      kind: 'fit_in',
      slotted: true,
      status: 'arrived',
      authorizedBy: null,
      overbookReason: null,
    });
    expect(a.startsAt).toBe(ag.horario(0, '09:00'));
    expect(a.arrived?.userId).toBe(net.reception.id);
    // 9h01: o das 9h encheu (1 vaga): o próximo livre é o das 9h30.
    t.clock.advance(MINUTO);
    const b = await encaixar(recepcao, { patientId: mae, mode: 'slot' });
    expect(b.startsAt).toBe(ag.horario(0, '09:30'));
    // 9h02: extraordinário, fora da grade: a Recepção não autoriza; o Gerente autoriza com o motivo.
    t.clock.advance(MINUTO);
    expectProblem(
      await recepcao.post(
        '/appointments/fit-in',
        { unitId: unidade, patientId: filho, mode: 'extra', reason: 'travel', items: [{ vaccineId: sup.vacinaId }] },
        naUnidade(unidade),
      ),
      403,
      'access.forbidden',
    );
    expectProblem(
      await gerente.post(
        '/appointments/fit-in',
        { unitId: unidade, patientId: filho, mode: 'extra', items: [{ vaccineId: sup.vacinaId }] },
        naUnidade(unidade),
      ),
      400,
      'validation_failed',
    );
    const c = await encaixar(gerente, { patientId: filho, mode: 'extra', reason: 'travel' });
    expect(c).toMatchObject({ kind: 'fit_in', slotted: false, overbookReason: 'travel' });
    expect(c.authorizedBy?.userId).toBe(net.manager.id);
    expect(c.warnings.map((w) => w.kind)).toContain('overbooked');
    // 9h03: demanda espontânea, direto na fila.
    t.clock.advance(MINUTO);
    const d = await encaixar(recepcao, { patientId: avulsa, mode: 'walk_in' });
    expect(d).toMatchObject({ kind: 'walk_in', slotted: false, status: 'arrived' });
    // A mesma pessoa não entra duas vezes na fila de hoje.
    expectProblem(
      await recepcao.post(
        '/appointments/fit-in',
        { unitId: unidade, patientId: ana, mode: 'walk_in', items: [{ vaccineId: sup.vacinaId }] },
        naUnidade(unidade),
      ),
      409,
      'appointment.patient_conflict',
    );
    // Quem só aplica não encaixa.
    expectProblem(
      await aplicador.post(
        '/appointments/fit-in',
        { unitId: unidade, patientId: ana, mode: 'walk_in', items: [{ vaccineId: sup.vacinaId }] },
        naUnidade(unidade),
      ),
      403,
      'access.forbidden',
    );

    // A fila: pelo horário ou pela chegada, o que vier depois (quem foi para as 9h30 espera o horário dele).
    const q1 = await fila();
    expect(q1.waiting.map((e) => e.id)).toEqual([a.id, c.id, d.id, b.id]);
    expect(q1.waiting.map((e) => e.position)).toEqual([1, 2, 3, 4]);
    expect(q1.waiting[0]!.estimatedStartAt).toBe(t.clock.now().toISOString());
    expect(Date.parse(q1.waiting[1]!.estimatedStartAt!) - t.clock.now().getTime()).toBe(15 * MINUTO);
    expect(q1.summary).toMatchObject({ waiting: 4, inService: 0, fitInsWaiting: 4, avgServiceMinutes: 15 });
    expect(q1.waiting[0]!.waitMinutes).toBe(3);

    // O Aplicador chama e inicia: fica como o profissional; conclui sem aplicar (a dose volta).
    t.clock.advance(2 * MINUTO);
    const iniciado = await aplicador.post(`/appointments/${a.id}/start`, { version: a.version }, naUnidade(unidade));
    expectStatus(iniciado, 200);
    const emAtendimento = AppointmentDetailSchema.parse(iniciado.body);
    expect(emAtendimento).toMatchObject({ status: 'in_service' });
    expect(emAtendimento.serviceStarted?.userId).toBe(novo.created.user.id);
    expectProblem(
      await aplicador.post(`/appointments/${a.id}/start`, { version: emAtendimento.version }, naUnidade(unidade)),
      409,
      'appointment.invalid_transition',
    );
    const q2 = await fila(aplicador);
    expect(q2.inService.map((e) => e.id)).toEqual([a.id]);
    expect(q2.inService[0]!.professional?.userId).toBe(novo.created.user.id);
    expect(q2.waiting.map((e) => e.position)).toEqual([1, 2, 3]);
    t.clock.advance(10 * MINUTO);
    const concluido = await aplicador.post(
      `/appointments/${a.id}/complete`,
      { version: emAtendimento.version },
      naUnidade(unidade),
    );
    expectStatus(concluido, 200);
    const fim = AppointmentDetailSchema.parse(concluido.body);
    expect(fim.status).toBe('completed');
    expect(fim.items[0]).toMatchObject({ status: 'released', releasedReason: 'not_applied' });
    // A pessoa da demanda espontânea foi embora antes do atendimento.
    const saiu = await recepcao.post(`/appointments/${d.id}/leave`, { version: d.version }, naUnidade(unidade));
    expectStatus(saiu, 200);
    expect(AppointmentDetailSchema.parse(saiu.body)).toMatchObject({ status: 'left' });
    expectProblem(
      await recepcao.post(`/appointments/${a.id}/leave`, { version: fim.version }, naUnidade(unidade)),
      409,
      'appointment.invalid_transition',
    );
    // Na fila não se cancela nem se marca falta: é concluir ou registrar a saída.
    expectProblem(
      await recepcao.post(`/appointments/${b.id}/cancel`, { version: b.version, reason: 'other' }, naUnidade(unidade)),
      409,
      'appointment.invalid_transition',
    );

    const q3 = await fila();
    expect(q3.waiting.map((e) => e.id)).toEqual([c.id, b.id]);
    expect(q3.done.map((e) => e.status).sort()).toEqual(['completed', 'left']);
    expect(q3.summary).toMatchObject({ waiting: 2, completed: 1, left: 1 });

    // Os indicadores do dia, pela agenda: 3 encaixes e 1 demanda espontânea; só os que ocupam horário contam na vaga.
    const dia = await agenda(recepcao, `unitId=${unidade}&from=${ag.hoje()}&to=${ag.hoje()}`);
    const resumo = agendaSummaryOf(dia.entries, dia.days, ag.hoje(), t.clock.now());
    expect(resumo).toMatchObject({
      fitIns: 3,
      walkIns: 1,
      waiting: 2,
      completed: 1,
      left: 1,
      capacity: 20,
      occupied: 2,
    });
    // A auditoria registra o tipo, o modo e quem autorizou, sem nome nem vacina.
    const criados = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'appointment.created' }, orderBy: { occurredAt: 'asc' } }),
    );
    expect(criados.map((e) => (e.changes as { mode?: string }).mode)).toEqual(['slot', 'slot', 'extra', 'walk_in']);
    expect(JSON.stringify(criados.map((e) => e.changes))).not.toMatch(/Maria|Isolamento/);
    const acoes = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { action: { in: ['appointment.service_started', 'appointment.completed', 'appointment.left'] } },
      }),
    );
    expect(acoes.map((e) => e.action).sort()).toEqual([
      'appointment.completed',
      'appointment.left',
      'appointment.service_started',
    ]);
    expect(await divergencias(owner, net.tenantId)).toBe(0);

    // 18h: a unidade fechou; não há encaixe nem demanda espontânea.
    const tarde = await pessoaNova();
    t.clock.advance(9 * HOUR);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    expectProblem(
      await recepcao.post(
        '/appointments/fit-in',
        { unitId: unidade, patientId: tarde, mode: 'walk_in', items: [{ vaccineId: sup.vacinaId }] },
        naUnidade(unidade),
      ),
      422,
      'appointment.unit_closed',
    );
  });

  it('encaixe no horário livre sem vaga hoje: recusa e sugere a fila', async () => {
    // Todos os horários de hoje, das 9h às 17h30, ocupados (1 vaga cada): o encaixe no horário livre não acha.
    const horarios: string[] = [];
    for (let h = 9; h < 18; h += 1)
      horarios.push(`${String(h).padStart(2, '0')}:00`, `${String(h).padStart(2, '0')}:30`);
    await inTenant(owner, net.tenantId, async (tx) => {
      for (const [i, hora] of horarios.entries()) {
        const patient = await tx.patient.findFirstOrThrow({
          where: { id: i % 2 === 0 ? familia.maeId : familia.filhoId },
        });
        await tx.appointment.create({
          data: {
            tenantId: net.tenantId,
            unitId: unidade,
            patientId: patient.id,
            startsAt: new Date(ag.horario(0, hora)),
            createdBy: net.reception.id,
          },
        });
      }
    });
    expectProblem(
      await recepcao.post(
        '/appointments/fit-in',
        { unitId: unidade, patientId: ana, mode: 'slot', items: [{ vaccineId: sup.vacinaId }] },
        naUnidade(unidade),
      ),
      409,
      'appointment.no_free_slot_today',
    );
    const proximo = AppointmentNextAvailableSchema.parse(
      (await recepcao.get(`/appointments/next-available?unitId=${unidade}`, soUnidade(unidade))).body,
    );
    expect(proximo).toMatchObject({ openNow: true, first: { date: addDays(ag.hoje(), 1), time: '08:00' } });
    expect((await encaixar(recepcao, { patientId: ana, mode: 'walk_in' })).kind).toBe('walk_in');
  });

  it('(0.52.0) vacinas para agendar: todas as ativas do catálogo, com o preço da unidade ou sem preço', async () => {
    const criar = async (path: string, body: object) => {
      const res = await admin.post(path, body, chave());
      expectStatus(res, 201);
      return res.body as { id: string; version: number };
    };
    const semPreco = await criar('/vaccines', { name: 'Zeta Agenda Sem Preço', route: 'intramuscular' });
    const daRede = await criar('/vaccines', { name: 'Alfa Agenda Preço da Rede', route: 'intramuscular' });
    const inativa = await criar('/vaccines', { name: 'Beta Agenda Inativa', route: 'intramuscular' });
    await criar('/sale-prices', { itemKind: 'vaccine', itemId: daRede.id, unitId: null, price: '150.00' });
    await criar('/sale-prices', { itemKind: 'vaccine', itemId: sup.vacinaId, unitId: null, price: '90.00' });
    t.clock.advance(MINUTO);
    // O preço da unidade vence o da rede; o de outra unidade não conta.
    await criar('/sale-prices', { itemKind: 'vaccine', itemId: sup.vacinaId, unitId: unidade, price: '80.50' });
    const outra = net.units.find((u) => u.id !== unidade)!.id;
    await criar('/sale-prices', { itemKind: 'vaccine', itemId: daRede.id, unitId: outra, price: '10.00' });
    expectStatus(await admin.post(`/vaccines/${inativa.id}/deactivate`, { version: inativa.version }, chave()), 200);

    const res = await recepcao.get(`/appointments/vaccine-options?unitId=${unidade}`, soUnidade(unidade));
    expectStatus(res, 200);
    const opcoes = AppointmentVaccineOptionsSchema.parse(res.body);
    expect(opcoes.unitId).toBe(unidade);
    const porId = new Map(opcoes.items.map((i) => [i.vaccineId, i]));
    expect(porId.get(semPreco.id)).toEqual({ vaccineId: semPreco.id, name: 'Zeta Agenda Sem Preço', price: null });
    expect(porId.get(daRede.id)).toMatchObject({ price: '150.00' });
    expect(porId.get(sup.vacinaId)).toMatchObject({ name: sup.vacinaNome, price: '80.50' });
    expect(porId.has(inativa.id)).toBe(false);
    const nomes = opcoes.items.map((i) => i.name);
    expect(nomes.indexOf('Alfa Agenda Preço da Rede')).toBeLessThan(nomes.indexOf('Zeta Agenda Sem Preço'));

    // Quem não agenda (Aplicador) não lê; a Recepção não lê a unidade em que não agenda.
    const papeis = await systemRoleIds(owner, net.tenantId);
    const aplicador = (
      await createUser(t, admin, { memberships: [{ roleId: papeis.vaccinator, unitId: unidade }] }, { login: true })
    ).browser!;
    expectProblem(
      await aplicador.get(`/appointments/vaccine-options?unitId=${unidade}`, soUnidade(unidade)),
      403,
      'access.forbidden',
    );
    expect(
      expectProblem(
        await recepcao.get(`/appointments/vaccine-options?unitId=${outra}`, soUnidade(unidade)),
        400,
        'validation_failed',
      ).errors?.[0]?.path,
    ).toBe('unitId');
  });
});
