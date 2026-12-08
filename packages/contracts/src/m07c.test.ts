import { describe, expect, it } from 'vitest';
import {
  AgendaQuerySchema,
  type AgendaDay,
  type AgendaEntry,
  AppointmentFitInRequestSchema,
  NETWORK_DEFAULT_SCHEDULE,
  addDays,
  agendaDayOf,
  agendaSummaryOf,
  buildQueue,
  dayCapacity,
  queueKeyOf,
} from './appointments.js';
import { cityKey, easterOf, hasMunicipalHolidays, holidayOn, holidaysOf } from './holidays.js';
import { PERMISSION_CATALOG } from './permissions.js';

const maceio = { uf: 'AL', city: 'Maceió' };
const recife = { uf: 'PE', city: 'Recife' };

describe('feriados (ADR-0044)', () => {
  it('calcula a Páscoa', () => {
    expect(easterOf(2025)).toBe('2025-04-20');
    expect(easterOf(2026)).toBe('2026-04-05');
    expect(easterOf(2027)).toBe('2027-03-28');
    expect(easterOf(2038)).toBe('2038-04-25');
  });

  it('Maceió tem os nacionais, os de Alagoas e os municipais, com a lei de origem', () => {
    const list = holidaysOf(2026, maceio);
    expect(list.map((h) => h.date)).toEqual([
      '2026-01-01',
      '2026-04-03',
      '2026-04-21',
      '2026-05-01',
      '2026-06-04',
      '2026-06-24',
      '2026-06-29',
      '2026-08-27',
      '2026-09-07',
      '2026-09-16',
      '2026-10-12',
      '2026-11-02',
      '2026-11-15',
      '2026-11-20',
      '2026-12-08',
      '2026-12-25',
    ]);
    expect(list.every((h) => h.source.length > 0)).toBe(true);
    expect(list.find((h) => h.date === '2026-06-04')).toMatchObject({ name: 'Corpus Christi', scope: 'municipal' });
    expect(list.find((h) => h.date === '2026-04-03')).toMatchObject({
      name: 'Sexta-feira da Paixão',
      scope: 'national',
    });
  });

  it('outra cidade fica só com os nacionais (e os do estado que tiver regra)', () => {
    expect(holidaysOf(2026, recife)).toHaveLength(10);
    expect(holidaysOf(2026, { uf: 'AL', city: 'Arapiraca' })).toHaveLength(13);
    expect(hasMunicipalHolidays(maceio)).toBe(true);
    expect(hasMunicipalHolidays(recife)).toBe(false);
  });

  it('o 20 de novembro nacional vale desde 2024', () => {
    expect(holidayOn('2023-11-20', recife)).toBeNull();
    expect(holidayOn('2024-11-20', recife)?.name).toBe('Dia Nacional de Zumbi e da Consciência Negra');
  });

  it('o ponto facultativo não é feriado (Carnaval, Quarta-feira de Cinzas)', () => {
    expect(holidayOn('2026-02-16', maceio)).toBeNull();
    expect(holidayOn('2026-02-17', maceio)).toBeNull();
    expect(holidayOn('2026-02-18', maceio)).toBeNull();
  });

  it('compara a cidade sem acento, caixa e espaços', () => {
    expect(cityKey('  MACEIÓ ')).toBe('maceio');
    expect(holidayOn('2026-12-08', { uf: 'al', city: 'maceio' })?.name).toBe('Nossa Senhora da Conceição');
  });

  it('os feriados móveis andam com a Páscoa', () => {
    expect(holidayOn('2027-03-26', maceio)?.name).toBe('Sexta-feira da Paixão');
    expect(holidayOn('2027-05-27', maceio)?.name).toBe('Corpus Christi');
  });
});

describe('horário padrão da rede e dia da agenda (ADR-0044)', () => {
  const schedule = NETWORK_DEFAULT_SCHEDULE;

  it('segunda a sexta: 20 horários de 30 minutos, das 08h00 às 17h30, sem fechar no almoço', () => {
    for (const date of ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']) {
      const day = agendaDayOf(schedule, date, null, maceio);
      expect(day.closedReason).toBeNull();
      expect(day.times).toHaveLength(20);
      expect(day.times[0]).toBe('08:00');
      expect(day.times.at(-1)).toBe('17:30');
      expect(day.times).toEqual(expect.arrayContaining(['12:00', '12:30', '13:00', '13:30']));
    }
  });

  it('sábado: 8 horários, das 08h00 às 11h30', () => {
    const day = agendaDayOf(schedule, '2026-12-19', null, maceio);
    expect(day.times).toEqual(['08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30']);
  });

  it('domingo fecha, também numa grade própria que abra no domingo', () => {
    expect(agendaDayOf(schedule, '2026-12-20', null, maceio)).toMatchObject({ times: [], closedReason: 'sunday' });
    const ownGrid = { slotMinutes: 30, hours: [{ weekday: 7, start: '08:00', end: '12:00' }] };
    expect(agendaDayOf(ownGrid, '2026-12-20', null, maceio).closedReason).toBe('sunday');
  });

  it('feriado fecha com o nome, também com horário especial na data', () => {
    const day = agendaDayOf(schedule, '2026-12-08', null, maceio);
    expect(day).toMatchObject({ times: [], closedReason: 'holiday' });
    expect(day.holiday?.name).toBe('Nossa Senhora da Conceição');
    const special = { kind: 'special_hours' as const, start: '08:00', end: '10:00' };
    expect(agendaDayOf(schedule, '2026-12-08', special, maceio).closedReason).toBe('holiday');
    // Em Recife, 8 de dezembro é dia normal.
    expect(agendaDayOf(schedule, '2026-12-08', null, recife).times).toHaveLength(20);
  });

  it('o fechamento da data fecha o dia', () => {
    const closed = { kind: 'closed' as const, start: null, end: null };
    expect(agendaDayOf(schedule, '2026-12-14', closed, maceio).closedReason).toBe('exception');
  });

  it('a semana sem feriado tem 108 vagas por unidade (216 com duas)', () => {
    let week = 0;
    for (let d = 0; d < 7; d++) week += dayCapacity(schedule, addDays('2026-12-14', d), null, maceio);
    expect(week).toBe(108);
    expect(week * 2).toBe(216);
    // A semana de 07/12 tem o feriado de 08/12 em Maceió.
    let holidayWeek = 0;
    for (let d = 0; d < 7; d++) holidayWeek += dayCapacity(schedule, addDays('2026-12-07', d), null, maceio);
    expect(holidayWeek).toBe(88);
  });
});

const entry = (over: Partial<AgendaEntry> & Pick<AgendaEntry, 'id'>): AgendaEntry => ({
  unitId: '00000000-0000-4000-8000-000000000001',
  startsAt: '2026-12-14T12:00:00.000Z',
  date: '2026-12-14',
  time: '09:00',
  kind: 'scheduled',
  slotted: true,
  status: 'scheduled',
  patient: { id: '00000000-0000-4000-8000-0000000000aa', name: 'Pessoa Teste', age: 30, isMinor: false },
  vaccines: ['Gripe'],
  arrivedAt: null,
  serviceStartedAt: null,
  professional: null,
  finishedAt: null,
  overbookReason: null,
  version: 1,
  ...over,
});

describe('fila (ADR-0044)', () => {
  const now = new Date('2026-12-14T12:10:00.000Z'); // 09:10 em Maceió

  it('quem chega cedo não passa na frente de quem marcou antes; a demanda espontânea vai pela chegada', () => {
    const early = entry({
      id: 'a',
      startsAt: '2026-12-14T12:30:00.000Z', // 09:30
      status: 'arrived',
      arrivedAt: '2026-12-14T11:55:00.000Z', // 08:55
    });
    const late = entry({
      id: 'b',
      startsAt: '2026-12-14T11:30:00.000Z', // 08:30
      status: 'arrived',
      arrivedAt: '2026-12-14T11:50:00.000Z', // 08:50
    });
    const walkIn = entry({
      id: 'c',
      kind: 'walk_in',
      slotted: false,
      startsAt: '2026-12-14T12:00:00.000Z',
      status: 'arrived',
      arrivedAt: '2026-12-14T12:00:00.000Z', // 09:00
    });
    expect(queueKeyOf(early)).toBe(Date.parse('2026-12-14T12:30:00.000Z'));
    const queue = buildQueue([early, walkIn, late], { now, capacity: 1 });
    expect(queue.waiting.map((e) => [e.id, e.position])).toEqual([
      ['b', 1],
      ['c', 2],
      ['a', 3],
    ]);
    expect(queue.waiting[0]!.lateMinutes).toBe(20);
    expect(queue.waiting[0]!.waitMinutes).toBe(20);
    expect(queue.summary).toMatchObject({ waiting: 3, fitInsWaiting: 1, maxWaitMinutes: 20, delayMinutes: 40 });
  });

  it('a previsão é uma estimativa pela média do dia e pela capacidade', () => {
    const inService = entry({
      id: 'x',
      status: 'in_service',
      arrivedAt: '2026-12-14T11:58:00.000Z',
      serviceStartedAt: '2026-12-14T12:05:00.000Z',
    });
    const waiting = ['1', '2'].map((id, i) =>
      entry({
        id,
        kind: 'walk_in',
        slotted: false,
        status: 'arrived',
        arrivedAt: `2026-12-14T12:0${String(i)}:00.000Z`,
      }),
    );
    const one = buildQueue([inService, ...waiting], { now, capacity: 1 });
    expect(one.summary.avgServiceMinutes).toBe(15);
    expect(one.waiting.map((e) => e.estimatedStartAt)).toEqual([
      '2026-12-14T12:25:00.000Z',
      '2026-12-14T12:40:00.000Z',
    ]);
    const two = buildQueue([inService, ...waiting], { now, capacity: 2 });
    expect(two.waiting.map((e) => e.estimatedStartAt)).toEqual([
      '2026-12-14T12:10:00.000Z',
      '2026-12-14T12:25:00.000Z',
    ]);
    expect(one.inService[0]!.serviceMinutes).toBe(5);
  });

  it('separa quem ainda não chegou e quem já terminou', () => {
    const q = buildQueue(
      [
        entry({ id: 'e', status: 'confirmed' }),
        entry({
          id: 'd',
          status: 'completed',
          arrivedAt: '2026-12-14T11:00:00.000Z',
          serviceStartedAt: '2026-12-14T11:10:00.000Z',
          finishedAt: '2026-12-14T11:20:00.000Z',
        }),
        entry({
          id: 'l',
          status: 'left',
          arrivedAt: '2026-12-14T11:00:00.000Z',
          finishedAt: '2026-12-14T11:30:00.000Z',
        }),
      ],
      { now, capacity: 1 },
    );
    expect(q.expected.map((e) => e.id)).toEqual(['e']);
    expect(q.done.map((e) => e.id)).toEqual(['l', 'd']);
    expect(q.summary).toMatchObject({ expected: 1, completed: 1, left: 1, avgWaitMinutes: 10 });
  });
});

describe('indicadores do dia', () => {
  it('conta por tipo e situação e calcula a ocupação', () => {
    const day: AgendaDay = {
      unitId: '00000000-0000-4000-8000-000000000001',
      date: '2026-12-14',
      closedReason: null,
      holiday: null,
      exceptionReason: null,
      capacity: 20,
      occupied: 5,
      available: 12,
      slots: null,
    };
    const summary = agendaSummaryOf(
      [
        entry({ id: '1' }),
        entry({ id: '2', status: 'confirmed' }),
        entry({ id: '3', kind: 'fit_in', status: 'arrived', arrivedAt: '2026-12-14T12:00:00.000Z' }),
        entry({
          id: '4',
          kind: 'walk_in',
          slotted: false,
          status: 'in_service',
          arrivedAt: '2026-12-14T11:40:00.000Z',
          serviceStartedAt: '2026-12-14T12:00:00.000Z',
        }),
        entry({ id: '5', status: 'cancelled' }),
        entry({ id: '6', date: '2026-12-15' }),
      ],
      [day],
      '2026-12-14',
      new Date('2026-12-14T12:10:00.000Z'),
    );
    expect(summary).toMatchObject({
      scheduled: 2,
      fitIns: 1,
      walkIns: 1,
      confirmed: 1,
      awaitingConfirmation: 1,
      waiting: 1,
      inService: 1,
      cancelled: 1,
      capacity: 20,
      occupied: 5,
      available: 12,
      occupancyRate: 25,
      avgWaitMinutes: 15,
    });
  });
});

describe('pedidos e permissões (0.49.0)', () => {
  it('a agenda vai até 42 dias', () => {
    expect(AgendaQuerySchema.safeParse({ from: '2026-12-01', to: '2027-01-11' }).success).toBe(true);
    expect(AgendaQuerySchema.safeParse({ from: '2026-12-01', to: '2027-01-12' }).success).toBe(false);
    expect(AgendaQuerySchema.safeParse({ from: '2026-12-10', to: '2026-12-01' }).success).toBe(false);
  });

  it('o encaixe extraordinário exige o motivo', () => {
    const base = {
      unitId: '00000000-0000-4000-8000-000000000001',
      patientId: '00000000-0000-4000-8000-000000000002',
      items: [{ vaccineId: '00000000-0000-4000-8000-000000000003' }],
    };
    expect(AppointmentFitInRequestSchema.safeParse({ ...base, mode: 'extra' }).success).toBe(false);
    expect(AppointmentFitInRequestSchema.safeParse({ ...base, mode: 'extra', reason: 'travel' }).success).toBe(true);
    expect(AppointmentFitInRequestSchema.safeParse({ ...base, mode: 'walk_in' }).success).toBe(true);
  });

  it('as permissões novas são de unidade e não sensíveis', () => {
    for (const code of ['appointments.attend', 'appointments.fit_in_extra']) {
      expect(PERMISSION_CATALOG.find((p) => p.code === code)).toMatchObject({
        module: 'appointments',
        sensitive: false,
        networkOnly: false,
      });
    }
  });
});
