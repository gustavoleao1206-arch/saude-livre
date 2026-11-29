import { describe, expect, it } from 'vitest';
import {
  addDays,
  AppointmentCreateRequestSchema,
  AppointmentListQuerySchema,
  daysFrom,
  fefoPick,
  firstNameOf,
  inMessageWindow,
  instantOf,
  localDateTimeOf,
  nextSendAt,
  openingHoursErrors,
  ScheduleExceptionCreateRequestSchema,
  slotTimesOf,
  UnitScheduleUpdateRequestSchema,
  weekdayOf,
  withinReservationWindow,
  WHATSAPP_TEMPLATES,
} from './appointments.js';

const TZ = 'America/Maceio';

describe('M07a: horários no fuso da unidade', () => {
  it('converte dia e hora da unidade em instante e de volta', () => {
    const at = instantOf('2026-11-25', '09:30', TZ);
    expect(at.toISOString()).toBe('2026-11-25T12:30:00.000Z');
    expect(localDateTimeOf(at, TZ)).toEqual({ date: '2026-11-25', time: '09:30' });
    // Perto da meia-noite: o dia da unidade não é o dia UTC.
    expect(localDateTimeOf(new Date('2026-11-26T02:00:00Z'), TZ)).toEqual({ date: '2026-11-25', time: '23:00' });
    expect(instantOf('2026-11-25', '00:00', 'America/Manaus').toISOString()).toBe('2026-11-25T04:00:00.000Z');
  });

  it('dia da semana ISO e contas de datas', () => {
    expect(weekdayOf('2026-11-23')).toBe(1); // segunda
    expect(weekdayOf('2026-11-29')).toBe(7); // domingo
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(daysFrom('2026-11-23', '2026-11-30')).toBe(7);
  });
});

describe('M07a: grade da unidade (AG1)', () => {
  const schedule = {
    slotMinutes: 30,
    hours: [
      { weekday: 1, start: '08:00', end: '12:00' },
      { weekday: 1, start: '13:00', end: '14:15' },
    ],
  };

  it('os horários do dia saem da grade; a exceção fecha ou troca o dia', () => {
    expect(slotTimesOf(schedule, '2026-11-23', null)).toEqual([
      '08:00',
      '08:30',
      '09:00',
      '09:30',
      '10:00',
      '10:30',
      '11:00',
      '11:30',
      '13:00',
      '13:30',
    ]);
    expect(slotTimesOf(schedule, '2026-11-24', null)).toEqual([]);
    expect(slotTimesOf(schedule, '2026-11-23', { kind: 'closed', start: null, end: null })).toEqual([]);
    expect(slotTimesOf(schedule, '2026-11-24', { kind: 'special_hours', start: '09:00', end: '10:00' })).toEqual([
      '09:00',
      '09:30',
    ]);
  });

  it('recusa período invertido, sobreposto e mais de 4 por dia', () => {
    expect(openingHoursErrors([{ weekday: 2, start: '10:00', end: '09:00' }], 15)).toHaveLength(1);
    expect(
      openingHoursErrors(
        [
          { weekday: 2, start: '08:00', end: '12:00' },
          { weekday: 2, start: '11:00', end: '13:00' },
        ],
        15,
      ).map((e) => e.path),
    ).toEqual(['hours.1.start']);
    const many = [8, 9, 10, 11, 12].map((h) => ({
      weekday: 3,
      start: `${String(h).padStart(2, '0')}:00`,
      end: `${String(h).padStart(2, '0')}:30`,
    }));
    expect(openingHoursErrors(many, 15).some((e) => e.message.includes('4 períodos'))).toBe(true);
    const ok = UnitScheduleUpdateRequestSchema.safeParse({
      version: 0,
      slotMinutes: 15,
      capacityPerSlot: 3,
      minNoticeMinutes: 0,
      maxAdvanceDays: 60,
      hours: [{ weekday: 1, start: '08:00', end: '17:00' }],
    });
    expect(ok.success).toBe(true);
    expect(UnitScheduleUpdateRequestSchema.safeParse({ ...ok.data, slotMinutes: 7, hours: [] }).success).toBe(false);
  });

  it('exceção: fechado sem horário, especial com começo antes do fim', () => {
    expect(
      ScheduleExceptionCreateRequestSchema.safeParse({ date: '2026-12-25', kind: 'closed', reason: 'Natal' }).success,
    ).toBe(true);
    expect(
      ScheduleExceptionCreateRequestSchema.safeParse({
        date: '2026-12-24',
        kind: 'special_hours',
        start: '12:00',
        end: '08:00',
        reason: 'Véspera',
      }).success,
    ).toBe(false);
  });
});

describe('M07a: pedido de agendamento', () => {
  const base = {
    unitId: '01960000-0000-7000-8000-000000000001',
    patientId: '01960000-0000-7000-8000-000000000002',
    startsAt: '2026-11-25T09:30:00-03:00',
  };
  it('cada dose é um direito vendido ou uma vacina a vender, uma das duas, sem repetir o direito', () => {
    const e = '01960000-0000-7000-8000-000000000003';
    expect(AppointmentCreateRequestSchema.safeParse({ ...base, items: [{ entitlementId: e }] }).success).toBe(true);
    expect(AppointmentCreateRequestSchema.safeParse({ ...base, items: [{ vaccineId: e }] }).success).toBe(true);
    expect(AppointmentCreateRequestSchema.safeParse({ ...base, items: [{}] }).success).toBe(false);
    expect(
      AppointmentCreateRequestSchema.safeParse({ ...base, items: [{ entitlementId: e, vaccineId: e }] }).success,
    ).toBe(false);
    expect(
      AppointmentCreateRequestSchema.safeParse({ ...base, items: [{ entitlementId: e }, { entitlementId: e }] })
        .success,
    ).toBe(false);
    expect(AppointmentCreateRequestSchema.safeParse({ ...base, items: [] }).success).toBe(false);
  });
  it('a agenda consulta até 31 dias (contando o primeiro e o último)', () => {
    const q = { unitId: base.unitId, from: '2026-11-01', to: '2026-12-01' };
    expect(AppointmentListQuerySchema.safeParse(q).success).toBe(true);
    expect(AppointmentListQuerySchema.safeParse({ ...q, to: '2026-12-02' }).success).toBe(false);
    expect(AppointmentListQuerySchema.safeParse({ ...q, from: '2026-12-05' }).success).toBe(false);
  });
});

describe('M07a: reserva FEFO no lote que vale na data (F14, AG3)', () => {
  const lots = [
    { lotId: 'b', lotNumber: 'L2', expiresOn: '2026-12-10', available: 3 },
    { lotId: 'a', lotNumber: 'L1', expiresOn: '2026-11-28', available: 5 },
    { lotId: 'c', lotNumber: 'L3', expiresOn: '2027-06-30', available: 0 },
  ];
  it('o que vence primeiro entre os que valem na data e têm dose livre', () => {
    expect(fefoPick(lots, '2026-11-25')?.lotId).toBe('a');
    // Agendado para depois do vencimento do primeiro: vale o seguinte.
    expect(fefoPick(lots, '2026-11-30')?.lotId).toBe('b');
    expect(fefoPick(lots, '2026-11-25', ['a'])?.lotId).toBe('b');
    // Só o lote sem dose livre vale na data: nenhum.
    expect(fefoPick(lots, '2027-01-01')).toBeNull();
    // Vence no próprio dia: ainda vale.
    expect(fefoPick(lots, '2026-11-28')?.lotId).toBe('a');
  });
  it('a janela é de 7 dias', () => {
    expect(withinReservationWindow('2026-11-30', '2026-11-23')).toBe(true);
    expect(withinReservationWindow('2026-12-01', '2026-11-23')).toBe(false);
  });
});

describe('M07a: mensagens das 8h às 20h, só com o primeiro nome (AG4, regra 12)', () => {
  it('antes das 8h sai às 8h do dia; depois das 20h, às 8h do dia seguinte', () => {
    expect(nextSendAt(new Date('2026-11-25T09:00:00Z'), TZ).toISOString()).toBe('2026-11-25T11:00:00.000Z');
    const at = new Date('2026-11-25T15:00:00Z');
    expect(nextSendAt(at, TZ)).toBe(at);
    expect(nextSendAt(new Date('2026-11-25T23:30:00Z'), TZ).toISOString()).toBe('2026-11-26T11:00:00.000Z');
    expect(inMessageWindow(new Date('2026-11-25T22:59:00Z'), TZ)).toBe(true);
    expect(inMessageWindow(new Date('2026-11-25T23:00:00Z'), TZ)).toBe(false);
  });
  it('modelos sem dado de saúde: quatro parâmetros e botões curtos', () => {
    for (const t of Object.values(WHATSAPP_TEMPLATES)) {
      expect(t.body.match(/\{\{\d\}\}/g)).toEqual(['{{1}}', '{{2}}', '{{3}}', '{{4}}']);
      expect(t.body).not.toMatch(/vacina|dose|cpf/i);
      for (const b of t.buttons) expect(b.title.length).toBeLessThanOrEqual(20);
    }
    expect(firstNameOf('  Ana Beatriz Souza ')).toBe('Ana');
  });
});
