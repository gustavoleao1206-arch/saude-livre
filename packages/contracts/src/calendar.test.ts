import { describe, expect, it } from 'vitest';
import {
  AppointmentCalendarQuerySchema,
  buildIcs,
  calendarEventSummary,
  CALENDAR_FEED_TOKEN_PATTERN,
  icsFold,
  icsText,
} from './calendar.js';

describe('calendário (0.31.0)', () => {
  it('contagem do mês: até 42 dias, fim depois do início', () => {
    const unitId = '01900000-0000-7000-8000-000000000001';
    expect(AppointmentCalendarQuerySchema.safeParse({ unitId, from: '2026-11-30', to: '2027-01-10' }).success).toBe(
      true,
    );
    expect(AppointmentCalendarQuerySchema.safeParse({ unitId, from: '2026-11-30', to: '2027-01-11' }).success).toBe(
      false,
    );
    expect(AppointmentCalendarQuerySchema.safeParse({ unitId, from: '2026-12-02', to: '2026-12-01' }).success).toBe(
      false,
    );
  });

  it('o título não leva o nome do paciente (CE2)', () => {
    expect(calendarEventSummary('Serraria')).toBe('Agendamento · Serraria');
  });

  it('texto escapado, linhas dobradas em 75 octetos e CRLF', () => {
    expect(icsText('a;b,c\\d\ne')).toBe(String.raw`a\;b\,c\\d\ne`);
    const folded = icsFold(`DESCRIPTION:${'ç'.repeat(60)}`);
    for (const line of folded.split('\r\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, '')).toBe(`DESCRIPTION:${'ç'.repeat(60)}`);
    const ics = buildIcs({
      name: 'Agenda · Serraria',
      now: new Date('2026-11-30T12:00:00Z'),
      events: [
        {
          uid: 'a1@saude-livre',
          start: new Date('2026-12-01T12:00:00Z'),
          end: new Date('2026-12-01T12:30:00Z'),
          summary: calendarEventSummary('Serraria'),
          location: 'Serraria',
          description: 'Detalhes no Saúde Livre CRM',
          url: 'https://example.test/agendamentos/a1',
        },
      ],
    });
    expect(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(ics).toContain('DTSTART:20261201T120000Z\r\nDTEND:20261201T123000Z\r\nSUMMARY:Agendamento · Serraria');
    expect(ics.endsWith('END:VEVENT\r\nEND:VCALENDAR\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/\n/);
  });

  it('token do link: 43 caracteres base64url', () => {
    expect(CALENDAR_FEED_TOKEN_PATTERN.test('a'.repeat(43))).toBe(true);
    expect(CALENDAR_FEED_TOKEN_PATTERN.test('a'.repeat(42))).toBe(false);
    expect(CALENDAR_FEED_TOKEN_PATTERN.test(`${'a'.repeat(42)}/`)).toBe(false);
  });
});
