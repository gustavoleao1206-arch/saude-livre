import {
  addDays,
  localDateTimeOf,
  ScheduleRulesSchema,
  VACCINATION_SCHEDULE_VERSION,
  VaccinationForecastSchema,
  VaccinationForecastSuggestionSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { AppointmentsJobService } from '../../src/modules/appointments/appointments-job.service.js';
import { MessageQueueService } from '../../src/modules/messaging/message-queue.service.js';
import { expectProblem, expectStatus, HOUR, type TestBrowser } from '../support/auth-app.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';
import { naUnidade, relogioDaAgenda, venderDoses } from '../appointments/support.js';
import { abrirAgenda, type Central, montarCentral } from './support.js';

const DIA = 24 * HOUR;

/** Central de Vacinação (ADR-0068), cenário 07: o retorno e o que acontece com ele, sem perder o histórico. */
describe('Central de Vacinação: aprazamento, regras do calendário e lembretes', () => {
  let owner: PrismaClient;
  let c: Central;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    c = await montarCentral(owner, { clock: relogioDaAgenda() });
    await abrirAgenda(c);
  }, 60_000);
  afterEach(() => c.fechar());
  afterAll(() => owner.$disconnect());

  const sugerir = async (nav: TestBrowser, personId: string, entitlementId: string | null = null) => {
    const res = await nav.post('/vaccination-center/forecasts/suggestion', {
      unitId: c.unidade,
      personId,
      vaccineId: c.sup.vacinaId,
      entitlementId,
    });
    expectStatus(res, 200);
    return VaccinationForecastSuggestionSchema.parse(res.body);
  };
  const prever = (nav: TestBrowser, personId: string, over: Record<string, unknown>) =>
    nav.post(
      '/vaccination-center/forecasts',
      { unitId: c.unidade, personId, vaccineId: c.sup.vacinaId, basis: 'manual', confirm: true, ...over },
      chave(),
    );
  const criada = (res: Awaited<ReturnType<typeof prever>>) => {
    expectStatus(res, 201);
    return VaccinationForecastSchema.parse(res.body);
  };
  const job = () => c.t.app.get(AppointmentsJobService).runOnce();
  const enviar = () => c.t.app.get(MessageQueueService).runOnce();
  /** Cada mensagem com o que aconteceu com ela: esperando, enviada ou cancelada. */
  const mensagens = async () =>
    (await c.db((tx) => tx.outboundMessage.findMany({ include: { events: true }, orderBy: { createdAt: 'asc' } }))).map(
      (m) => ({
        appointmentId: m.appointmentId,
        template: m.template,
        status: ['cancelled', 'sent'].find((k) => m.events.some((e) => e.kind === k)) ?? 'queued',
      }),
    );

  it('sem regra aprovada, a data do calendário fica para revisão; o profissional define a dele, com registro', async () => {
    const pessoa = await c.pessoa({ fullName: 'Retorno Fictício', birthDate: '1950-03-10' });
    const s = await sugerir(c.aplicadora, pessoa);
    expect(s.reviewReasons).toContain('rules_not_approved');
    const calendario = s.options.find((o) => o.basis === 'schedule')!;
    expect(calendario).toMatchObject({ canConfirm: false, ruleVersion: VACCINATION_SCHEDULE_VERSION });
    expect(s.canConfirm).toBe(true);
    const pedido = { basis: 'schedule', dose: calendario.dose, dueOn: calendario.dueOn };
    expectProblem(await prever(c.aplicadora, pessoa, pedido), 422, 'forecast.rules_not_approved');
    // Sem confirmar, entra para revisão e não vira data de retorno.
    const revisao = criada(await prever(c.aplicadora, pessoa, { ...pedido, confirm: false }));
    expect(revisao).toMatchObject({ status: 'review', confirmed: null });
    let lista = await c.retornos(c.recepcao, { unitId: c.unidade, view: 'review' });
    expect(lista.items).toMatchObject([
      { patient: { personId: pessoa }, day: null, forecast: { id: revisao.id, status: 'review' } },
    ]);

    // Data que não é a calculada não passa por calculada; a do profissional diz a origem.
    const outraData = addDays(c.ag.hoje(), 45);
    expectProblem(
      await prever(c.aplicadora, pessoa, { basis: 'schedule', dueOn: outraData, replacesId: revisao.id }),
      400,
      'validation_failed',
    );
    // Quem não viu a revisão não passa por cima dela.
    expectProblem(await prever(c.gerente, pessoa, { dueOn: outraData }), 409, 'forecast.changed');
    const definida = criada(
      await prever(c.gerente, pessoa, { dueOn: outraData, replacesId: revisao.id, note: 'Combinado com a família.' }),
    );
    expect(definida).toMatchObject({
      status: 'confirmed',
      basis: 'manual',
      dueOn: outraData,
      confirmed: { council: 'COREN' },
    });
    lista = await c.retornos(c.recepcao);
    expect(lista.items).toMatchObject([{ day: outraData, dayBasis: 'forecast', overdue: false }]);
    expect(lista.counts).toMatchObject({ next: 1, review: 0, overdue: 0, all: 1 });
    // A anterior continua gravada; a observação não vai para a auditoria.
    const historico = await c.db((tx) => tx.doseForecast.findMany({ orderBy: { createdAt: 'asc' } }));
    expect(historico.map((f) => f.status)).toEqual(['superseded', 'confirmed']);
    expect(JSON.stringify(await c.db((tx) => tx.auditEvent.findMany()))).not.toContain('Combinado');

    // Quem aplica sem registro não confirma; a Recepção não registra.
    const { nav: semRegistro } = await c.usuario('vaccinator', c.unidade);
    expectProblem(
      await prever(semRegistro, pessoa, { dueOn: outraData, replacesId: definida.id }),
      422,
      'application.registry_required',
    );
    expectProblem(await prever(c.recepcao, pessoa, { dueOn: outraData }), 403, 'access.forbidden');
    // Data no passado e ano digitado errado: recusados.
    for (const dueOn of [addDays(c.ag.hoje(), -1), '2126-01-10'])
      expectProblem(await prever(c.gerente, pessoa, { dueOn, replacesId: definida.id }), 400, 'validation_failed');
    // Encerrar pede motivo e tira da lista.
    expectStatus(
      await c.gerente.post(
        `/vaccination-center/forecasts/${definida.id}/cancellation`,
        { reason: 'Fez em outro local' },
        chave(),
      ),
      200,
    );
    expect((await c.retornos(c.recepcao)).items).toEqual([]);
  });

  it('o responsável técnico aprova e revoga as regras; a aprovação vale para a versão que foi lida', async () => {
    const regras = async (nav: TestBrowser) =>
      ScheduleRulesSchema.parse((await nav.get('/vaccination-center/schedule-rules')).body);
    expect(await regras(c.aplicadora)).toMatchObject({ approved: false, decision: null, canDecide: false });
    const decidir = (corpo: object, nav: TestBrowser) =>
      nav.post('/vaccination-center/schedule-rules/decision', corpo, chave());
    // Quem administra a rede, sem registro profissional, não aprova regra clínica.
    expectProblem(
      await decidir({ version: VACCINATION_SCHEDULE_VERSION, decision: 'approved' }, c.admin),
      422,
      'application.registry_required',
    );
    const { nav: responsavel } = await c.usuario('network_admin', c.unidade, true);
    expectProblem(
      await decidir({ version: 'versao-antiga', decision: 'approved' }, responsavel),
      400,
      'validation_failed',
    );
    expectProblem(
      await decidir({ version: VACCINATION_SCHEDULE_VERSION, decision: 'approved' }, c.aplicadora),
      403,
      'access.forbidden',
    );
    // Aprovar de novo não cria outra decisão.
    for (let i = 0; i < 2; i += 1)
      expectStatus(await decidir({ version: VACCINATION_SCHEDULE_VERSION, decision: 'approved' }, responsavel), 200);
    expect(await c.db((tx) => tx.vaccinationScheduleApproval.count())).toBe(1);
    expect(await regras(c.aplicadora)).toMatchObject({ approved: true, decision: { kind: 'approved' } });

    const pessoa = await c.pessoa({ birthDate: '1950-03-10' });
    const s = await sugerir(c.aplicadora, pessoa);
    expect(s.reviewReasons).toEqual([]);
    const o = s.options.find((x) => x.basis === 'schedule')!;
    expect(o.canConfirm).toBe(true);
    const f = criada(await prever(c.aplicadora, pessoa, { basis: 'schedule', dose: o.dose, dueOn: o.dueOn }));
    expect(f).toMatchObject({ status: 'confirmed', ruleVersion: VACCINATION_SCHEDULE_VERSION });

    expectProblem(
      await decidir({ version: VACCINATION_SCHEDULE_VERSION, decision: 'revoked' }, responsavel),
      400,
      'validation_failed',
    );
    expectStatus(
      await decidir(
        { version: VACCINATION_SCHEDULE_VERSION, decision: 'revoked', note: 'Nota técnica nova' },
        responsavel,
      ),
      200,
    );
    const outra = await c.pessoa({ birthDate: '1950-03-10' });
    expectProblem(
      await prever(c.aplicadora, outra, { basis: 'schedule', dose: o.dose, dueOn: o.dueOn }),
      422,
      'forecast.rules_not_approved',
    );
  });

  it('o intervalo do pacote sugere a data, e a dose prevista e contratada aparece uma vez só', async () => {
    const pessoa = await c.pessoa({ fullName: 'Pacote Fictício' });
    const { direitos } = await c.venderPacote({ pessoaId: pessoa, doses: 2, intervalo: 30 });
    const aplicada = await c.aplicar(c.gerente, direitos[0]!);
    const dia = localDateTimeOf(new Date(aplicada.applied.at), c.ag.tz).date;
    const s = await sugerir(c.aplicadora, pessoa, direitos[1]);
    const doPacote = s.options.find((o) => o.basis === 'package')!;
    expect(doPacote).toMatchObject({ dueOn: addDays(dia, 30), canConfirm: true });
    expect(doPacote.explanation).toContain('conforme o pacote');
    const f = criada(
      await prever(c.aplicadora, pessoa, {
        basis: 'package',
        entitlementId: direitos[1],
        dose: 'D2',
        dueOn: doPacote.dueOn,
      }),
    );
    const lista = await c.retornos(c.aplicadora);
    expect(lista.items).toHaveLength(1);
    expect(lista.items[0]).toMatchObject({
      entitlementId: direitos[1],
      number: 2,
      count: 2,
      dayBasis: 'forecast',
      forecast: { id: f.id },
    });
    // Aplicar a 2ª encerra a previsão sozinha, e o histórico guarda o que foi combinado.
    await c.aplicar(c.gerente, direitos[1]!, { dose: 'D2' });
    expect((await c.retornos(c.aplicadora)).items).toEqual([]);
    expect(await c.db((tx) => tx.doseForecast.findUniqueOrThrow({ where: { id: f.id } }))).toMatchObject({
      status: 'done',
    });
  });

  it('duas pessoas marcam o mesmo retorno ao mesmo tempo: vale um, e a outra é avisada', async () => {
    const pessoa = await c.pessoa();
    const respostas = await Promise.all([
      prever(c.gerente, pessoa, { dueOn: addDays(c.ag.hoje(), 30) }),
      prever(c.aplicadora, pessoa, { dueOn: addDays(c.ag.hoje(), 40) }),
    ]);
    expect(respostas.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await c.db((tx) => tx.doseForecast.count())).toBe(1);
  });

  it('reagendar, faltar e cancelar não consomem a dose, guardam o histórico, e o lembrete antigo não sai', async () => {
    const pessoa = await c.pessoa({ fullName: 'Agenda Fictícia' });
    const direitos = (
      await venderDoses(c.admin, c.unidade, {
        vacinaId: c.sup.vacinaId,
        beneficiarioId: pessoa,
        pagadorId: c.familia.maeId,
        quantidade: 4,
      })
    ).direitos;
    const remarcado = await c.agendar(pessoa, [direitos[0]!], c.ag.horario(4, '09:00'));
    const aplicado = await c.agendar(pessoa, [direitos[1]!], c.ag.horario(4, '10:00'));
    const desmarcado = await c.agendar(pessoa, [direitos[2]!], c.ag.horario(4, '11:00'));
    const faltou = await c.agendar(pessoa, [direitos[3]!], c.ag.horario(4, '14:00'));

    // Na véspera, as confirmações entram na fila de envio, mas ainda não saíram.
    c.t.clock.advance(3 * DIA);
    await c.entrarDeNovo();
    expect(await job()).toMatchObject({ confirmations: 4 });
    expect((await mensagens()).map((m) => m.status)).toEqual(['queued', 'queued', 'queued', 'queued']);
    const naAgenda = async (id: string, acao: string, corpo: object = {}) => {
      const { version } = await c.db((tx) => tx.appointment.findUniqueOrThrow({ where: { id } }));
      const res = await c.recepcao.post(`/appointments/${id}/${acao}`, { version, ...corpo }, naUnidade(c.unidade));
      // Reagendar cria outro horário (201); cancelar muda o que existe (200).
      expectStatus(res, acao === 'reschedule' ? 201 : 200);
    };
    await naAgenda(remarcado.id, 'reschedule', { startsAt: c.ag.horario(9, '09:00') });
    await naAgenda(desmarcado.id, 'cancel', { reason: 'patient_request' });
    await c.aplicar(c.gerente, direitos[1]!);

    const antigas = await mensagens();
    const da = (appointmentId: string) => antigas.filter((m) => m.appointmentId === appointmentId);
    for (const id of [remarcado.id, aplicado.id, desmarcado.id]) {
      const confirmacao = da(id).find((m) => m.template === 'appointment_confirmation')!;
      expect(confirmacao.status, id).toBe('cancelled');
    }
    await enviar();
    const enviadas = (await mensagens()).filter((m) => m.status === 'sent');
    expect(enviadas.filter((m) => m.template === 'appointment_confirmation').map((m) => m.appointmentId)).toEqual([
      faltou.id,
    ]);

    // No fim do dia seguinte, quem não veio fica como falta, e a dose continua dele.
    c.t.clock.advance(2 * DIA);
    await c.entrarDeNovo();
    await job();
    const doses = await c.db((tx) => tx.doseEntitlement.findMany({ where: { id: { in: direitos } } }));
    expect(doses.find((d) => d.id === direitos[3])!.status).toBe('pending');
    const atrasados = await c.retornos(c.recepcao, { unitId: c.unidade, view: 'overdue' });
    expect(atrasados.items.map((i) => [i.entitlementId, i.dayBasis])).toEqual([[direitos[3], 'no_show']]);
    // O mesmo número do indicador e do filtro de atrasadas da fila.
    expect((await c.resumo(c.recepcao)).indicators.overdue).toBe(1);
    const naFila = await c.fila(c.recepcao, { unitId: c.unidade, period: 'all', focus: 'overdue' });
    expect(naFila.items.map((i) => i.entitlementId)).toEqual([direitos[3]]);

    const res = await c.gerente.get(`/vaccination-center/people/${pessoa}`, { csrf: true });
    expectStatus(res, 200);
    const linha = (res.body as { timeline: { kind: string }[] }).timeline.map((e) => e.kind);
    for (const kind of ['applied', 'scheduled', 'rescheduled', 'no_show', 'appointment_cancelled'])
      expect(linha, kind).toContain(kind);
  });
});
