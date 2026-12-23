import { randomUUID } from 'node:crypto';
import {
  addDays,
  AppointmentDetailSchema,
  holidayOn,
  SUNDAY,
  type VaccinationAttendance,
  VaccinationAttendanceDetailSchema,
  VaccinationDoseOutcomeSchema,
  VaccinationOverviewSchema,
  VaccinationProfessionalsSchema,
  VaccinationRevenuePageSchema,
  VaccinationRoomPageSchema,
  type VaccinationRoomRequest,
  weekdayOf,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { divergencias, naUnidade, receberLote, soUnidade, venderDoses } from '../appointments/support.js';
import { expectProblem, expectStatus, FakeClock, type TestBrowser } from '../support/auth-app.js';
import { createOwnerClient } from '../support/db.js';
import { cpfValido } from '../support/patients.js';
import { abrirAgenda, type Central, montarCentral } from './support.js';

const MINUTO = 60_000;
const DIA = 86_400_000;

/** O último dia útil sem feriado, às 8h50 de Maceió: o banco não aceita aplicação depois da hora dele. */
function ultimoDiaUtil(): FakeClock {
  const lugar = { uf: 'AL', city: 'Maceió' };
  for (let dia = new Date(Date.now() - DIA); ; dia = new Date(dia.getTime() - DIA)) {
    const iso = dia.toISOString().slice(0, 10);
    const semana = weekdayOf(iso);
    if (semana !== SUNDAY && semana !== 6 && holidayOn(iso, lugar) === null) {
      return new FakeClock(new Date(`${iso}T11:50:00.000Z`));
    }
  }
}

/** A sala por atendimento e a Visão geral (ADR-0074), contra a API e o PostgreSQL. */
describe('Sala de vacinação por atendimento', () => {
  let owner: PrismaClient;
  let c: Central;
  let lote: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    c = await montarCentral(owner, { clock: ultimoDiaUtil(), env: { RNDS_PROVIDER: 'disabled' } });
    await abrirAgenda(c);
    lote = await receberLote(c.admin, c.sup, c.unidade, {
      lote: 'SALA1',
      validade: addDays(c.ag.hoje(), 300),
      doses: 40,
      hoje: c.ag.hoje(),
    });
  }, 60_000);
  afterEach(async () => {
    expect(await divergencias(owner, c.net.tenantId)).toBe(0);
    await c.fechar();
  });
  afterAll(() => owner.$disconnect());

  const vender = async (beneficiarioId: string, quantidade = 1, intent = 'scheduled') =>
    venderDoses(c.admin, c.unidade, {
      vacinaId: c.sup.vacinaId,
      beneficiarioId,
      pagadorId: c.familia.maeId,
      quantidade,
      intent,
    });
  const sala = async (nav: TestBrowser, filtros: Partial<VaccinationRoomRequest> = {}) => {
    const res = await nav.post('/vaccination-center/room/query', { unitId: c.unidade, ...filtros });
    expectStatus(res, 200);
    return VaccinationRoomPageSchema.parse(res.body);
  };
  const abrir = async (nav: TestBrowser, id: string) => {
    const res = await nav.get(`/vaccination-center/attendances/${id}`, { csrf: true });
    expectStatus(res, 200);
    return VaccinationAttendanceDetailSchema.parse(res.body);
  };
  const versao = async (id: string) =>
    (await c.db((tx) => tx.appointment.findUniqueOrThrow({ where: { id } }))).version;
  const passo = async (nav: TestBrowser, id: string, acao: 'check-in' | 'start' | 'complete' | 'leave') =>
    nav.post(`/appointments/${id}/${acao}`, { version: await versao(id) }, naUnidade(c.unidade));
  const chegar = async (id: string) => expectStatus(await passo(c.recepcao, id, 'check-in'), 200);
  const iniciar = async (nav: TestBrowser, id: string) => expectStatus(await passo(nav, id, 'start'), 200);
  const assumir = (nav: TestBrowser, id: string, version: number, key: string = randomUUID()) =>
    nav.post(
      `/vaccination-center/attendances/${id}/transfer`,
      { version, reason: 'shift_change' },
      { headers: { 'Idempotency-Key': key, 'X-Unit-Id': c.unidade } },
    );
  /** O relógio anda aos poucos: a sessão parada por meia hora expira, e na sala alguém está sempre usando a tela. */
  const passar = async (minutos: number) => {
    for (let resta = minutos; resta > 0; resta -= 10) {
      c.t.clock.advance(Math.min(resta, 10) * MINUTO);
      for (const nav of [c.admin, c.gerente, c.aplicadora, c.recepcao]) expectStatus(await nav.get('/me'), 200);
    }
  };
  /** Aplicada pela hora do relógio do teste, para contar em "hoje". */
  const aplicada = () => ({ appliedAt: c.t.clock.now().toISOString(), lotId: lote });
  const desfecho = async (nav: TestBrowser, direito: string) => {
    const res = await nav.get(`/vaccination-center/doses/${direito}/outcome?unitId=${c.unidade}`, soUnidade(c.unidade));
    expectStatus(res, 200);
    return VaccinationDoseOutcomeSchema.parse(res.body);
  };
  /** Pessoa com doses vendidas e horário marcado para hoje. */
  const marcar = async (nome: string, hora: string, doses = 1) => {
    const pessoaId = await c.pessoa({ fullName: nome });
    const { direitos } = await vender(pessoaId, doses);
    const { id } = await c.agendar(pessoaId, direitos, c.ag.horario(0, hora));
    return { pessoaId, direitos, id };
  };
  const linha = (itens: VaccinationAttendance[], id: string) => itens.find((i) => i.appointmentId === id);

  it('o exemplo da especificação: chegada 9h23, espera de 19 min às 9h42, duas doses e só a primeira confirmada', async () => {
    const a = await marcar('Exemplo da Sala', '09:30', 2);
    let p = await sala(c.aplicadora, { stage: 'expected' });
    expect(p).toMatchObject({
      total: 1,
      counts: { waiting: 0, in_service: 0, expected: 1, applied: 0 },
      matches: null,
    });
    expect(p.items[0]).toMatchObject({ stage: 'expected', arrivedAt: null, waitMinutes: null, professional: null });

    await passar(33);
    await chegar(a.id);
    // A chegada repetida (dois cliques, a tela atualizada) não cria outra linha.
    expectProblem(await passo(c.recepcao, a.id, 'check-in'), 409, 'appointment.invalid_transition');
    await passar(19);
    p = await sala(c.aplicadora);
    expect(p).toMatchObject({ total: 1, counts: { waiting: 1, expected: 0 } });
    expect(p.items).toHaveLength(1);
    expect(p.items[0]).toMatchObject({ waitMinutes: 19, serviceMinutes: null, stage: 'waiting', kind: 'scheduled' });
    expect(p.items[0]!.doses.map((d) => [d.number, d.count, d.status, d.origin])).toEqual([
      [1, 2, 'open', 'private'],
      [2, 2, 'open', 'private'],
    ]);
    // Quem não lê vendas não recebe o pagamento.
    expect(p.items[0]!.doses.every((d) => d.payment === null)).toBe(true);
    expect((await sala(c.gerente)).items[0]!.doses.every((d) => d.payment === 'unpaid')).toBe(true);

    await iniciar(c.aplicadora, a.id);
    await passar(5);
    p = await sala(c.aplicadora, { stage: 'in_service' });
    expect(p).toMatchObject({ total: 1, counts: { waiting: 0, in_service: 1 }, next: null });
    // Iniciar preserva a espera; o tempo em sala é outro número.
    expect(p.items[0]).toMatchObject({ waitMinutes: 19, serviceMinutes: 5, mine: true });

    const registro = await c.aplicar(c.aplicadora, a.direitos[0]!, { ...aplicada(), appointmentId: a.id });
    p = await sala(c.aplicadora, { stage: 'in_service' });
    expect(p.counts).toMatchObject({ in_service: 1, applied: 1 });
    expect(p.items[0]!.doses.map((d) => [d.status, d.applicationId])).toEqual([
      ['applied', registro.id],
      ['open', null],
    ]);
    // Encerrar com uma dose por aplicar: ela volta a pendente, sem consumir nada.
    const antes = await c.estoque(lote);
    expectStatus(await passo(c.aplicadora, a.id, 'complete'), 200);
    expect((await sala(c.aplicadora, { stage: 'in_service' })).total).toBe(0);
    expect((await abrir(c.aplicadora, a.id)).attendance).toMatchObject({ stage: 'done', status: 'completed' });
    expect((await c.estoque(lote)).onHand).toBe(antes.onHand);
    expect(await desfecho(c.aplicadora, a.direitos[1]!)).toMatchObject({ state: 'open', application: null });
  });

  it('a ordem é a da agenda, as contagens somam todas as páginas e dois atendimentos da mesma pessoa não se misturam', async () => {
    const cedo = await marcar('Bruna Horário', '09:30');
    const tarde = await marcar('Caio Adiantado', '10:30');
    const semHora = await c.pessoa({ fullName: 'Dora Espontânea' });
    await passar(15);
    // Chegou às 9h05 para as 10h30: entra na vez do horário.
    await chegar(tarde.id);
    await passar(10);
    const encaixe = await c.recepcao.post(
      '/appointments/fit-in',
      {
        unitId: c.unidade,
        patientId: semHora,
        mode: 'walk_in',
        items: (await vender(semHora)).direitos.map((entitlementId) => ({ entitlementId })),
      },
      naUnidade(c.unidade),
    );
    expectStatus(encaixe, 201);
    const espontanea = AppointmentDetailSchema.parse(encaixe.body).id;
    await passar(5);
    await chegar(cedo.id);
    let p = await sala(c.gerente);
    expect(p.items.map((i) => i.appointmentId)).toEqual([espontanea, cedo.id, tarde.id]);
    expect(p.next).toMatchObject({ appointmentId: espontanea, inResults: true });
    expect(linha(p.items, espontanea)).toMatchObject({ startsAt: null, kind: 'walk_in' });

    // Uma linha por página: o total continua o da fila inteira, e nenhuma linha se repete.
    const vistos: string[] = [];
    let cursor: string | null = null;
    do {
      p = await sala(c.gerente, { limit: 1, cursor });
      if (cursor === null) expect(p).toMatchObject({ total: 3, counts: { waiting: 3 } });
      else expect(p).toMatchObject({ total: null, counts: null, next: null });
      vistos.push(...p.items.map((i) => i.appointmentId!));
      cursor = p.nextCursor;
    } while (cursor);
    expect(vistos).toEqual([espontanea, cedo.id, tarde.id]);

    // A mesma pessoa com outro horário hoje: dois atendimentos, cada um com o próprio código.
    const outro = await c.agendar(cedo.pessoaId, (await vender(cedo.pessoaId)).direitos, c.ag.horario(0, '15:00'));
    const codigo = async (stage: 'waiting' | 'expected') =>
      (await sala(c.gerente, { stage, search: 'bruna horario' })).items.map((i) => i.code);
    const [umaVez, outraVez] = [await codigo('waiting'), await codigo('expected')];
    expect([umaVez.length, outraVez.length]).toEqual([1, 1]);
    expect(umaVez[0]).not.toBe(outraVez[0]);
    expect((await abrir(c.gerente, outro.id)).attendance.code).toBe(outraVez[0]);
  });

  it('a busca diz em que etapa a pessoa está, e o próximo da fila avisa quando está fora dela', async () => {
    const cpf = cpfValido();
    const primeira = await marcar('Primeira Da Fila', '09:00');
    const outra = await marcar('Segunda Procurada', '09:30');
    const pacote = await c.pessoa({ fullName: 'Pacote Procurado', cpf });
    const { direitos, vendaId } = await c.venderPacote({ pessoaId: pacote, doses: 3 });
    const doPacote = await c.agendar(pacote, [direitos[0]!], c.ag.horario(0, '10:00'));
    await chegar(primeira.id);
    await passar(1);
    await chegar(outra.id);

    let p = await sala(c.gerente, { search: 'segunda procurada' });
    expect(p.items.map((i) => i.appointmentId)).toEqual([outra.id]);
    expect(p).toMatchObject({ total: 1, counts: { waiting: 2, expected: 1 }, matches: { waiting: 1, expected: 0 } });
    expect(p.next).toMatchObject({ appointmentId: primeira.id, inResults: false });
    // Em outra etapa: nada na fila, e a contagem mostra onde está.
    for (const search of ['PACOTE procurado', cpf]) {
      p = await sala(c.gerente, { search });
      expect(p, search).toMatchObject({ items: [], total: 0, matches: { waiting: 0, in_service: 0, expected: 1 } });
    }
    const venda = await c.db((tx) => tx.sale.findUniqueOrThrow({ where: { id: vendaId } }));
    p = await sala(c.gerente, { stage: 'expected', search: String(venda.number) });
    expect(p.items.map((i) => i.appointmentId)).toEqual([doPacote.id]);
    expect(p.items[0]!.doses).toMatchObject([{ origin: 'package', number: 1, count: 3, saleNumber: venda.number }]);
    // Quem não lê o cadastro não procura por CPF, e quem não lê vendas não filtra pagamento.
    expect((await sala(c.aplicadora, { stage: 'expected', search: cpf })).items).toEqual([]);
    expectProblem(
      await c.aplicadora.post('/vaccination-center/room/query', { unitId: c.unidade, payment: 'paid' }),
      403,
      'access.forbidden',
    );
    // Os filtros valem para a mesma dose e aparecem nas contagens de todas as etapas.
    p = await sala(c.gerente, { origin: 'package' });
    expect(p).toMatchObject({ items: [], matches: { waiting: 0, expected: 1 } });
    p = await sala(c.gerente, { origin: 'private', vaccineId: c.sup.vacinaId, lot: 'sala' });
    expect(p.matches).toMatchObject({ waiting: 2, expected: 0 });
    expect((await sala(c.gerente, { vaccineId: randomUUID() })).matches).toMatchObject({ waiting: 0, expected: 0 });
    expect((await sala(c.gerente, { stage: 'expected', payment: 'paid' })).total).toBe(1);
  });

  it('a compra de hoje sem chegada fica à parte, uma linha por pessoa, e vira atendimento uma vez só', async () => {
    const pessoaId = await c.pessoa({ fullName: 'Comprou Agora' });
    const { direitos } = await vender(pessoaId, 2, 'immediate');
    let p = await sala(c.recepcao, { stage: 'purchase' });
    const minha = p.items.find((i) => i.patient.personId === pessoaId)!;
    expect(minha).toMatchObject({ appointmentId: null, arrivedAt: null, waitMinutes: null, stage: 'purchase' });
    expect(minha.doses.map((d) => d.entitlementId).sort()).toEqual([...direitos].sort());
    // A recepção não recebe dado clínico: nem a contagem das aplicadas.
    expect(p.counts).toMatchObject({ waiting: 0, applied: null });
    const quantas = p.counts!.purchase;
    const chegou = await c.recepcao.post(
      '/appointments/fit-in',
      {
        unitId: c.unidade,
        patientId: pessoaId,
        mode: 'walk_in',
        items: direitos.map((entitlementId) => ({ entitlementId })),
      },
      naUnidade(c.unidade),
    );
    expectStatus(chegou, 201);
    p = await sala(c.recepcao);
    expect(p.counts).toMatchObject({ waiting: 1, purchase: quantas - 1 });
    expect(p.items[0]!.doses).toHaveLength(2);
    // A mesma dose não entra em dois atendimentos.
    const repetida = await c.recepcao.post(
      '/appointments/fit-in',
      { unitId: c.unidade, patientId: pessoaId, mode: 'walk_in', items: [{ entitlementId: direitos[0]! }] },
      naUnidade(c.unidade),
    );
    expect(repetida.status).toBeGreaterThanOrEqual(400);
    expect((await sala(c.recepcao)).counts).toMatchObject({ waiting: 1 });
  });

  it('duas sessões iniciam ao mesmo tempo: só uma assume; a transferência pede motivo e fica registrada', async () => {
    const a = await marcar('Disputado Na Sala', '09:00', 2);
    await chegar(a.id);
    const v = await versao(a.id);
    const inicios = await Promise.all(
      [c.gerente, c.aplicadora].map((nav) =>
        nav.post(`/appointments/${a.id}/start`, { version: v }, naUnidade(c.unidade)),
      ),
    );
    expect(inicios.map((r) => r.status).sort()).toEqual([200, 409]);
    const iniciouGerente = inicios[0]!.status === 200;
    const [dono, outra] = iniciouGerente ? [c.gerente, c.aplicadora] : [c.aplicadora, c.gerente];
    const outraId = iniciouGerente ? c.aplicadoraId : c.net.manager.id;

    const ficha = await abrir(outra, a.id);
    expect(ficha.attendance.mine).toBe(false);
    expect(ficha.permissions).toEqual({
      checkIn: false,
      start: false,
      transfer: true,
      apply: false,
      complete: true,
      leave: false,
    });
    // Quem não está com o atendimento não registra por ele.
    expectProblem(
      await c.tentar(outra, a.direitos[0]!, { ...aplicada(), appointmentId: a.id }),
      409,
      'attendance.taken',
    );
    expect(await c.db((tx) => tx.vaccineApplication.count({ where: { entitlementId: a.direitos[0]! } }))).toBe(0);

    // Versão velha: recusada. A recepção não assume, porque não aplica.
    expectProblem(await assumir(outra, a.id, 1), 409, 'resource.version_conflict');
    expectProblem(await assumir(c.recepcao, a.id, ficha.attendance.version!), 403, 'access.forbidden');
    const key = randomUUID();
    const [um, dois] = [
      await assumir(outra, a.id, ficha.attendance.version!, key),
      await assumir(outra, a.id, ficha.attendance.version!, key),
    ];
    for (const r of [um, dois]) {
      expectStatus(r, 200);
      expect(VaccinationAttendanceDetailSchema.parse(r.body)).toMatchObject({
        attendance: { mine: true, professional: { id: outraId } },
        transfers: [{ reason: 'shift_change', to: { id: outraId } }],
      });
    }
    // Quem estava com ele perde o registro, e a espera e o início continuam os mesmos.
    expectProblem(
      await c.tentar(dono, a.direitos[0]!, { ...aplicada(), appointmentId: a.id }),
      409,
      'attendance.taken',
    );
    const depois = await abrir(dono, a.id);
    expect(depois.started).toEqual(ficha.started);
    expect(depois.attendance.arrivedAt).toBe(ficha.attendance.arrivedAt);
    // Assumir o que já é seu não grava nada.
    expectStatus(await assumir(outra, a.id, depois.attendance.version!), 200);
    const eventos = await c.db((tx) =>
      tx.auditEvent.findMany({ where: { action: 'appointment.service_transferred', entityId: a.id } }),
    );
    expect(eventos).toHaveLength(1);
    expect(await c.db((tx) => tx.appointmentServiceTransfer.count({ where: { appointmentId: a.id } }))).toBe(1);

    // Duas pessoas assumem no mesmo instante: uma transferência só passa com aquela versão.
    const terceira = await c.usuario('vaccinator', c.unidade, true);
    const atual = await versao(a.id);
    const disputa = await Promise.all([assumir(dono, a.id, atual), assumir(terceira.nav, a.id, atual)]);
    expect(disputa.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await abrir(c.gerente, a.id)).transfers).toHaveLength(2);
  });

  it('a mesma dose enviada de novo, com a mesma chave ou outra, gera uma aplicação, uma baixa e um registro oficial', async () => {
    const a = await marcar('Resposta Perdida', '09:00', 2);
    await chegar(a.id);
    await iniciar(c.aplicadora, a.id);
    const o = await c.opcoes(c.aplicadora, a.direitos[0]!);
    const corpo = {
      unitId: c.unidade,
      entitlementId: a.direitos[0]!,
      appointmentId: a.id,
      lotId: lote,
      dose: 'D1',
      route: 'intramuscular',
      site: 'left_deltoid',
      appliedAt: c.t.clock.now().toISOString(),
      screeningVersion: o.screening.version,
      screening: o.screening.questions.map((q) => ({
        questionId: q.id,
        answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
      })),
    };
    const enviar = (key: string) =>
      c.aplicadora.post('/applications', corpo, { headers: { 'Idempotency-Key': key, 'X-Unit-Id': c.unidade } });
    expect(await desfecho(c.aplicadora, a.direitos[0]!)).toMatchObject({ state: 'open' });
    const antes = await c.estoque(lote);
    const [k1, k2] = [randomUUID(), randomUUID()];
    // Dois envios juntos com chaves diferentes e, depois, a repetição com a primeira chave que passou.
    const juntos = await Promise.all([enviar(k1), enviar(k2)]);
    expect(juntos.map((r) => r.status).sort()).toEqual([201, 409]);
    const vencedora = juntos[0].status === 201 ? k1 : k2;
    const criada = juntos.find((r) => r.status === 201)!.body as { id: string };
    const repetida = await enviar(vencedora);
    expectStatus(repetida, 201);
    expect((repetida.body as { id: string }).id).toBe(criada.id);
    expect(await desfecho(c.aplicadora, a.direitos[0]!)).toMatchObject({
      state: 'applied',
      application: { id: criada.id, mine: true, lotNumber: 'SALA1' },
    });
    const fatos = await c.db(async (tx) => ({
      aplicacoes: await tx.vaccineApplication.count({ where: { entitlementId: a.direitos[0]! } }),
      oficiais: await tx.rndsOutbox.count({ where: { applicationId: criada.id } }),
      eventos: await tx.auditEvent.count({ where: { action: 'application.recorded', entityId: criada.id } }),
      receitas: await tx.saleRevenueEntry.count({ where: { applicationId: criada.id } }),
    }));
    expect(fatos).toMatchObject({ aplicacoes: 1, oficiais: 1 });
    expect(fatos.receitas).toBeLessThanOrEqual(1);
    expect((await c.estoque(lote)).onHand).toBe(antes.onHand - 1);
    // A segunda dose continua por aplicar, no mesmo atendimento.
    const ficha = await abrir(c.aplicadora, a.id);
    expect(ficha.attendance.doses.map((d) => d.status)).toEqual(['applied', 'open']);
  });

  it('o registro pelo atendimento confere pessoa, unidade e andamento; sem ele, vale o de sempre', async () => {
    const a = await marcar('Dona Do Atendimento', '09:00');
    const b = await marcar('Outra Pessoa', '09:30');
    await chegar(a.id);
    const tentar = (direito: string, appointmentId: string) =>
      c.tentar(c.aplicadora, direito, { ...aplicada(), appointmentId });
    expectProblem(await tentar(a.direitos[0]!, a.id), 409, 'attendance.not_in_service');
    await iniciar(c.aplicadora, a.id);
    // A dose de uma pessoa nunca entra no atendimento de outra.
    expectProblem(await tentar(b.direitos[0]!, a.id), 422, 'attendance.mismatch');
    expectProblem(await tentar(a.direitos[0]!, randomUUID()), 422, 'attendance.mismatch');
    // A última dose do atendimento encerra sozinha, como antes.
    await c.aplicar(c.aplicadora, a.direitos[0]!, { ...aplicada(), appointmentId: a.id });
    expect((await abrir(c.aplicadora, a.id)).attendance).toMatchObject({ stage: 'done', status: 'completed' });
    // Sem o atendimento no pedido (tela anterior), a dose de quem ainda não chegou continua podendo ser registrada.
    await c.aplicar(c.aplicadora, b.direitos[0]!, aplicada());
    expect((await sala(c.aplicadora)).counts).toMatchObject({ waiting: 0, in_service: 0, expected: 0, applied: 2 });
  });

  it('corrigir mantém a dose aplicada no atendimento; estornar a mostra estornada, sem voltar o atendimento', async () => {
    const a = await marcar('Corrigida E Estornada', '09:00', 2);
    await chegar(a.id);
    await iniciar(c.aplicadora, a.id);
    const x = await c.aplicar(c.aplicadora, a.direitos[0]!, { ...aplicada(), appointmentId: a.id });
    const y = await c.aplicar(c.aplicadora, a.direitos[1]!, { ...aplicada(), appointmentId: a.id, dose: 'D2' });
    const correcao = await c.gerente.post(
      `/applications/${x.id}/rectification`,
      {
        lotId: lote,
        dose: 'REF',
        site: x.site,
        appliedAt: x.applied.at,
        reason: 'A dose do registro estava diferente',
      },
      naUnidade(c.unidade),
    );
    expectStatus(correcao, 201);
    expectStatus(
      await c.gerente.post(
        `/applications/${y.id}/reversal`,
        { reason: 'Registro sem aplicação', doseOutcome: 'returned' },
        naUnidade(c.unidade),
      ),
      200,
    );
    const ficha = await abrir(c.gerente, a.id);
    expect(ficha.attendance.doses.map((d) => [d.status, d.applicationId])).toEqual([
      ['applied', (correcao.body as { id: string }).id],
      ['reversed', y.id],
    ]);
    expect((await sala(c.gerente)).counts).toMatchObject({ applied: 1 });
    expect(await desfecho(c.gerente, a.direitos[1]!)).toMatchObject({ state: 'open' });
  });

  it('cada perfil recebe só o que pode ver, e a leitura do atendimento é auditada', async () => {
    const a = await marcar('Perfis Da Sala', '09:00');
    await chegar(a.id);
    const recepcao = await abrir(c.recepcao, a.id);
    expect(recepcao.alerts).toBeNull();
    expect(recepcao.sales[0]).toMatchObject({ showsPeople: true, term: 'not_required' });
    expect(recepcao.sales[0]!.buyer).toBeTruthy();
    expect(recepcao.permissions).toMatchObject({ start: false, transfer: false, apply: false, leave: true });
    const aplicadora = await abrir(c.aplicadora, a.id);
    expect(aplicadora.alerts).toEqual([]);
    expect(aplicadora.sales[0]).toMatchObject({ showsPeople: false, buyer: null, financialResponsible: null });
    const lidas = await c.db((tx) =>
      tx.auditEvent.count({ where: { action: 'vaccination_center.attendance_viewed', entityId: a.id } }),
    );
    expect(lidas).toBe(2);
    // Outra unidade: quem não trabalha nela não vê, nem com o endereço do atendimento.
    const deFora = await c.usuario('vaccinator', c.outra, true);
    expectProblem(
      await deFora.nav.get(`/vaccination-center/attendances/${a.id}`, { csrf: true }),
      404,
      'resource.not_found',
    );
    expectProblem(
      await deFora.nav.post('/vaccination-center/room/query', { unitId: c.unidade }),
      400,
      'validation_failed',
    );
    expect((await sala(deFora.nav, { unitId: null })).counts).toMatchObject({ waiting: 0 });
    expectProblem(
      await deFora.nav.post(
        `/vaccination-center/attendances/${a.id}/transfer`,
        { version: 3, reason: 'support' },
        { headers: { 'Idempotency-Key': randomUUID() } },
      ),
      404,
      'resource.not_found',
    );
    expectProblem(
      await deFora.nav.get(`/vaccination-center/doses/${a.direitos[0]!}/outcome?unitId=${c.unidade}`),
      400,
      'validation_failed',
    );
    // O caixa vende, mas não vê a fila da vacinação.
    const caixa = await c.usuario('cashier', c.unidade);
    expectProblem(
      await caixa.nav.post('/vaccination-center/room/query', { unitId: c.unidade }),
      403,
      'access.forbidden',
    );
    // A Visão geral é da gestão.
    const periodo = { unitId: c.unidade, from: c.ag.hoje(), to: c.ag.hoje() };
    for (const nav of [c.aplicadora, c.recepcao]) {
      expectProblem(await nav.post('/vaccination-center/overview', periodo), 403, 'access.forbidden');
      expectProblem(await nav.post('/vaccination-center/overview/revenue', periodo), 403, 'access.forbidden');
    }
  });

  it('a compra nova de quem já está na sala aparece com o atendimento dele, sem perder a dose nem criar outra chegada', async () => {
    const a = await marcar('Voltou Ao Caixa', '09:00');
    await chegar(a.id);
    await iniciar(c.aplicadora, a.id);
    const { direitos } = await vender(a.pessoaId, 1, 'immediate');
    const compras = await sala(c.aplicadora, { stage: 'purchase' });
    expect(compras.items.find((i) => i.patient.personId === a.pessoaId)).toMatchObject({
      appointmentId: a.id,
      status: 'in_service',
      stage: 'purchase',
      doses: [{ entitlementId: direitos[0], status: 'open' }],
    });
    // O atendimento avisa que há uma dose fora dele, sem misturar com as que foram marcadas.
    const ficha = await abrir(c.aplicadora, a.id);
    expect(ficha.attendance.doses.map((d) => d.entitlementId)).toEqual(a.direitos);
    expect(ficha.purchases.map((d) => d.entitlementId)).toEqual(direitos);
    // A conferência direta registra a dose; a do atendimento continua por aplicar.
    await c.aplicar(c.aplicadora, direitos[0]!, aplicada());
    const depois = await abrir(c.aplicadora, a.id);
    expect(depois).toMatchObject({ purchases: [], attendance: { stage: 'in_service', doses: [{ status: 'open' }] } });
    expect((await sala(c.aplicadora, { stage: 'purchase' })).items.map((i) => i.patient.personId)).not.toContain(
      a.pessoaId,
    );
  });

  it('a dose que está em outro atendimento da pessoa é registrada lá, não no que está aberto', async () => {
    const a = await marcar('Dois Atendimentos', '09:00');
    const outro = await c.agendar(a.pessoaId, (await vender(a.pessoaId)).direitos, c.ag.horario(0, '10:00'));
    const direitoDoOutro = (await abrir(c.gerente, outro.id)).attendance.doses[0]!.entitlementId!;
    await chegar(a.id);
    await chegar(outro.id);
    await iniciar(c.aplicadora, a.id);
    expectProblem(
      await c.tentar(c.aplicadora, direitoDoOutro, { ...aplicada(), appointmentId: a.id }),
      422,
      'attendance.mismatch',
    );
    expect(await desfecho(c.aplicadora, direitoDoOutro)).toMatchObject({ state: 'open' });
    expect((await abrir(c.gerente, outro.id)).attendance).toMatchObject({ stage: 'waiting' });
  });

  it('registrar e encerrar no mesmo instante não se travam: um passa e o outro recebe a situação nova', async () => {
    const corridas = [
      ['Corrida Um', '09:00'],
      ['Corrida Dois', '09:30'],
      ['Corrida Três', '10:00'],
      ['Corrida Quatro', '10:30'],
    ] as const;
    for (const [nome, hora] of corridas) {
      const a = await marcar(nome, hora, 2);
      await chegar(a.id);
      await iniciar(c.aplicadora, a.id);
      const v = await versao(a.id);
      const [registro, fim] = await Promise.all([
        c.tentar(c.aplicadora, a.direitos[0]!, { ...aplicada(), appointmentId: a.id }),
        c.gerente.post(`/appointments/${a.id}/complete`, { version: v }, naUnidade(c.unidade)),
      ]);
      expect(registro.status, JSON.stringify(registro.body)).toBeOneOf([201, 409]);
      expect(fim.status, JSON.stringify(fim.body)).toBeOneOf([200, 409]);
      expect([registro.status, fim.status]).not.toEqual([409, 409]);
      const aplicacoes = await c.db((tx) => tx.vaccineApplication.count({ where: { entitlementId: a.direitos[0]! } }));
      expect(aplicacoes).toBe(registro.status === 201 ? 1 : 0);
    }
  });

  it('três doses contratadas contam uma vez cada: marcar e reservar a primeira não a duplica, e aplicar só ela deixa duas', async () => {
    const pessoaId = await c.pessoa({ fullName: 'Três Doses' });
    const { direitos } = await c.venderPacote({ pessoaId, doses: 3 });
    const abertas = async () =>
      (await c.fila(c.gerente, { unitId: c.unidade, period: 'all', personId: pessoaId })).items;
    expect(await abertas()).toHaveLength(3);
    const { id } = await c.agendar(pessoaId, [direitos[0]!], c.ag.horario(0, '09:30'));
    const lista = await abertas();
    expect(lista).toHaveLength(3);
    expect(lista.filter((d) => d.situation === 'reserved').map((d) => d.entitlementId)).toEqual([direitos[0]]);
    expect(lista.every((d) => d.originKind === 'package')).toBe(true);
    await chegar(id);
    await iniciar(c.aplicadora, id);
    await c.aplicar(c.aplicadora, direitos[0]!, { ...aplicada(), appointmentId: id });
    expect((await abertas()).map((d) => d.entitlementId).sort()).toEqual([direitos[1]!, direitos[2]!].sort());
  });

  it('a Visão geral soma o mesmo que as listas que ela abre, e o faturamento sai da receita reconhecida', async () => {
    const hoje = c.ag.hoje();
    const paga = await c.pessoa({ fullName: 'Pacote Pago' });
    const { direitos } = await c.venderPacote({ pessoaId: paga, doses: 3 });
    const a = await c.agendar(paga, [direitos[0]!], c.ag.horario(0, '09:00'));
    await chegar(a.id);
    await passar(20);
    await iniciar(c.aplicadora, a.id);
    await passar(10);
    await c.aplicar(c.aplicadora, direitos[0]!, { ...aplicada(), appointmentId: a.id });
    const espera = await marcar('Ainda Espera', '10:00');
    await chegar(espera.id);

    const visao = async (corpo: Record<string, unknown> = {}) => {
      const res = await c.admin.post('/vaccination-center/overview', { unitId: null, from: hoje, to: hoje, ...corpo });
      expectStatus(res, 200);
      return VaccinationOverviewSchema.parse(res.body);
    };
    const v = await visao();
    const local = v.units.find((u) => u.unit.id === c.unidade)!;
    const listas = {
      waiting: (await sala(c.admin)).total,
      appliedToday: (await c.historico(c.admin, { unitId: c.unidade, from: hoje, to: hoje })).total,
      paidNotApplied: (await c.fila(c.admin, { unitId: c.unidade, period: 'all', payment: 'paid', limit: 100 })).items
        .length,
      open: (await c.fila(c.admin, { unitId: c.unidade, period: 'all', limit: 100 })).items.length,
      overdue: (await c.retornos(c.admin, { unitId: c.unidade, view: 'overdue' })).items.length,
    };
    expect(local).toMatchObject(listas);
    expect(local).toMatchObject({
      appliedToday: 1,
      applied: 1,
      wait: { averageMinutes: 20, measured: 1, withoutArrival: 0 },
    });
    expect((await sala(c.admin, { stage: 'started', from: hoje, to: hoje })).items).toMatchObject([
      { appointmentId: a.id, waitMinutes: 20, serviceMinutes: 10, stage: 'done' },
    ]);
    expect(local.official).toEqual({ enabled: false, pending: 1, errors: 0, review: 0, late: 0 });
    expect(v.professionals).toEqual([
      {
        professional: { id: c.aplicadoraId, name: expect.any(String) as string },
        applied: 1,
        people: 1,
        averageServiceMinutes: 10,
      },
    ]);
    // O consolidado é a soma das unidades: nenhuma venda conta duas vezes.
    const soma = (de: (u: (typeof v.units)[number]) => number) => v.units.reduce((n, u) => n + de(u), 0);
    expect(v.total.open).toBe(soma((u) => u.open));
    expect(Number(v.total.revenue!.amount)).toBeCloseTo(soma((u) => Number(u.revenue!.amount)));

    const lancamentos = await c.admin.post('/vaccination-center/overview/revenue', {
      unitId: c.unidade,
      from: hoje,
      to: hoje,
    });
    expectStatus(lancamentos, 200);
    const receita = VaccinationRevenuePageSchema.parse(lancamentos.body);
    expect(local.revenue).toEqual({ amount: receita.total!.amount, doses: receita.total!.entries });
    // A dose do pacote de R$ 300,00 com três doses: R$ 100,00.
    expect(receita.items).toMatchObject([
      {
        kind: 'dose_applied',
        amount: '100.00',
        origin: 'package',
        soldUnit: { id: c.unidade },
        appliedUnit: { id: c.unidade },
      },
    ]);
    // Os filtros mudam só o que dizem mudar.
    const outraPessoa = await visao({ professionalId: c.net.manager.id });
    expect(outraPessoa.total).toMatchObject({
      applied: 0,
      appliedToday: 0,
      open: v.total.open,
      waiting: v.total.waiting,
    });
    expect(outraPessoa.total.revenue).toEqual({ amount: '0.00', doses: 0 });
    const outraVacina = await visao({ vaccineId: randomUUID() });
    expect(outraVacina.total).toMatchObject({ applied: 0, open: 0, waiting: 0, overdue: 0, paidNotApplied: 0 });
    const ontem = await visao({ from: addDays(hoje, -7), to: addDays(hoje, -1) });
    expect(ontem.total).toMatchObject({ applied: 0, appliedToday: 1, waiting: 1, wait: { averageMinutes: null } });

    const nomes = await c.admin.get('/vaccination-center/professionals');
    expectStatus(nomes, 200);
    expect(VaccinationProfessionalsSchema.parse(nomes.body).items.map((i) => i.id)).toContain(c.aplicadoraId);
    // O histórico aceita os filtros novos.
    const filtrado = (corpo: Record<string, unknown>) => c.historico(c.admin, { unitId: c.unidade, ...corpo });
    expect((await filtrado({ professionalId: c.aplicadoraId, origin: 'package', payment: 'paid' })).total).toBe(1);
    expect((await filtrado({ origin: 'private' })).total).toBe(0);

    // Encerrado em outro dia, como a rotina da noite faz com o esquecido: a hora dela não vira tempo de atendimento.
    await c.db((tx) =>
      tx.appointment.update({
        where: { id: a.id },
        data: { serviceStartedAt: new Date(c.t.clock.now().getTime() - 2 * DIA), completedAt: c.t.clock.now() },
      }),
    );
    const antiga = addDays(hoje, -2);
    expect((await visao({ from: antiga })).professionals).toMatchObject([{ averageServiceMinutes: null }]);
    expect((await sala(c.admin, { stage: 'started', from: antiga, to: hoje })).items).toMatchObject([
      { appointmentId: a.id, serviceMinutes: null },
    ]);
    // Até um ano por consulta: a lista dos iniciados não lê o histórico inteiro.
    expectProblem(
      await c.admin.post('/vaccination-center/room/query', { stage: 'started', from: addDays(hoje, -400), to: hoje }),
      400,
      'validation_failed',
    );
  });
});
