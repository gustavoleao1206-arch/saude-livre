import { describe, expect, it } from 'vitest';
import {
  APPOINTMENT_CONTACT_OUTCOME_LABELS,
  AppointmentFollowUpListSchema,
  AppointmentOccupancyQuerySchema,
  attendanceNote,
  attendanceSince,
  contactOutcomeLabel,
  dayCapacity,
  NO_SHOW_CONTACT_OUTCOMES,
  NO_SHOW_RESOLVING_OUTCOMES,
  ratePercent,
} from './index.js';

const unitId = '0190c2a0-0000-7000-8000-000000000001';
/** Segunda a sexta, das 8h às 12h e das 13h às 17h, de 30 em 30 minutos, 3 vagas por horário. */
const grade = {
  slotMinutes: 30,
  capacityPerSlot: 3,
  hours: [1, 2, 3, 4, 5].flatMap((weekday) => [
    { weekday, start: '08:00', end: '12:00' },
    { weekday, start: '13:00', end: '17:00' },
  ]),
};

describe('A5 (0.46.0): faltas e ocupação à vista', () => {
  it('conta as faltas dos últimos 12 meses e escreve o texto só quando houver falta', () => {
    expect(attendanceSince('2026-12-06')).toBe('2025-12-06');
    expect(attendanceNote({ noShows: 0 })).toBeNull();
    expect(attendanceNote({ noShows: 1 })).toBe('Faltou 1 vez nos últimos 12 meses');
    expect(attendanceNote({ noShows: 3 })).toBe('Faltou 3 vezes nos últimos 12 meses');
  });

  it('as vagas do dia vêm da grade e da exceção da data', () => {
    const place = { uf: 'PE', city: 'Recife' };
    // 2026-12-07 é segunda: 16 horários × 3 vagas.
    expect(dayCapacity(grade, '2026-12-07', null, place)).toBe(48);
    // Domingo: fechado.
    expect(dayCapacity(grade, '2026-12-06', null, place)).toBe(0);
    expect(dayCapacity(grade, '2026-12-07', { kind: 'closed', start: null, end: null }, place)).toBe(0);
    expect(dayCapacity(grade, '2026-12-07', { kind: 'special_hours', start: '08:00', end: '10:00' }, place)).toBe(12);
    // (0.49.0) Feriado fecha: 8 de dezembro em Maceió.
    expect(dayCapacity(grade, '2026-12-08', null, { uf: 'AL', city: 'Maceió' })).toBe(0);
  });

  it('as taxas têm uma casa e ficam nulas sem o todo', () => {
    expect(ratePercent(1, 3)).toBe(33.3);
    expect(ratePercent(2, 2)).toBe(100);
    expect(ratePercent(0, 0)).toBeNull();
    // Com encaixe, a ocupação passa de 100%.
    expect(ratePercent(5, 4)).toBe(125);
  });

  it('a ocupação vai até 31 dias, com o fim depois do início', () => {
    expect(AppointmentOccupancyQuerySchema.safeParse({ unitId, from: '2026-12-01', to: '2026-12-31' }).success).toBe(
      true,
    );
    expect(AppointmentOccupancyQuerySchema.safeParse({ unitId, from: '2026-12-01', to: '2027-01-01' }).success).toBe(
      false,
    );
    expect(AppointmentOccupancyQuerySchema.safeParse({ unitId, from: '2026-12-02', to: '2026-12-01' }).success).toBe(
      false,
    );
  });

  it('o contato sobre a falta: sem "Confirmou", e "Cancelou" aparece como "Não quer remarcar"', () => {
    expect(NO_SHOW_CONTACT_OUTCOMES).not.toContain('confirmed');
    expect(NO_SHOW_RESOLVING_OUTCOMES).not.toContain('no_answer');
    expect(contactOutcomeLabel('cancelled', 'no_show')).toBe('Não quer remarcar');
    expect(contactOutcomeLabel('no_answer', 'no_show')).toBe('Não atendeu');
    expect(contactOutcomeLabel('cancelled', 'cancelled')).toBe(APPOINTMENT_CONTACT_OUTCOME_LABELS.cancelled);
    expect(contactOutcomeLabel('confirmed', 'confirmed')).toBe('Confirmou');
  });

  it('a lista de pendências traz o começo da janela das faltas e as faltas de cada pessoa', () => {
    const lista = AppointmentFollowUpListSchema.safeParse({
      items: [],
      messaging: 'disabled',
      from: '2026-12-06',
      to: '2026-12-13',
      noShowFrom: '2026-11-29',
    });
    expect(lista.success).toBe(true);
    expect(
      AppointmentFollowUpListSchema.safeParse({
        items: [],
        messaging: 'disabled',
        from: '2026-12-06',
        to: '2026-12-13',
      }).success,
    ).toBe(false);
  });
});
