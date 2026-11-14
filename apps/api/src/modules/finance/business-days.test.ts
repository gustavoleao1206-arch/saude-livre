import { describe, expect, it } from 'vitest';
import { easterSunday, isBusinessDay, nextBusinessDay } from './business-days.js';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);

describe('dias úteis bancários (2.4.10)', () => {
  it('calcula a Páscoa', () => {
    expect(iso(easterSunday(2026))).toBe('2026-04-05');
    expect(iso(easterSunday(2027))).toBe('2027-03-28');
    expect(iso(easterSunday(2030))).toBe('2030-04-21');
  });

  it('pula fim de semana, feriado fixo e os dias móveis sem expediente bancário', () => {
    expect(iso(nextBusinessDay(d('2026-11-13')))).toBe('2026-11-13'); // sexta comum
    expect(iso(nextBusinessDay(d('2026-11-14')))).toBe('2026-11-16'); // sábado → domingo 15/11 → segunda
    expect(iso(nextBusinessDay(d('2026-11-20')))).toBe('2026-11-23'); // Consciência Negra (sexta)
    expect(iso(nextBusinessDay(d('2026-12-25')))).toBe('2026-12-28'); // Natal (sexta)
    expect(iso(nextBusinessDay(d('2026-02-16')))).toBe('2026-02-18'); // Carnaval: segunda e terça
    expect(iso(nextBusinessDay(d('2026-04-03')))).toBe('2026-04-06'); // Sexta-feira Santa
    expect(iso(nextBusinessDay(d('2026-06-04')))).toBe('2026-06-05'); // Corpus Christi
    expect(isBusinessDay(d('2023-11-20'))).toBe(true); // antes da lei, 20/11 não era nacional
    // Decisão 27: véspera de Natal e último dia do ano sem expediente bancário.
    expect(iso(nextBusinessDay(d('2026-12-24')))).toBe('2026-12-28');
    expect(iso(nextBusinessDay(d('2026-12-31')))).toBe('2027-01-04');
  });
});
