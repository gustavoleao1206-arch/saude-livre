import { z } from 'zod';

/*
 * Feriados da agenda (ADR-0044, 0.49.0). Regras em código, com a lei de origem: valem para qualquer ano, funcionam sem
 * rede e são as mesmas na API e na tela. A unidade recebe os nacionais, os da sua UF e os da sua cidade.
 *
 * Ponto facultativo (Carnaval, Quarta-feira de Cinzas, vésperas) não é feriado e não fecha a agenda. Um fechamento por
 * decreto do ano entra como fechamento da data, na engrenagem da agenda.
 */

/** Data da última conferência das regras com as fontes oficiais. */
export const HOLIDAYS_REVIEWED_ON = '2026-12-08';

export const HOLIDAY_SCOPES = ['national', 'state', 'municipal'] as const;
export const HolidayScopeSchema = z.enum(HOLIDAY_SCOPES);
export type HolidayScope = z.infer<typeof HolidayScopeSchema>;
export const HOLIDAY_SCOPE_LABELS: Record<HolidayScope, string> = {
  national: 'Feriado nacional',
  state: 'Feriado estadual',
  municipal: 'Feriado municipal',
};

export const HolidaySchema = z
  .object({
    date: z.iso.date(),
    name: z.string(),
    scope: HolidayScopeSchema,
    /** A lei ou o decreto que cria o feriado. */
    source: z.string(),
  })
  .meta({ id: 'Holiday' });
export type Holiday = z.infer<typeof HolidaySchema>;

/** Onde fica a unidade: a UF e o nome da cidade, como no cadastro da unidade. */
export interface HolidayPlace {
  readonly uf: string;
  readonly city: string;
}

type HolidayDate = { readonly month: number; readonly day: number } | { readonly easterOffset: number };

interface HolidayRule {
  readonly name: string;
  readonly scope: HolidayScope;
  readonly date: HolidayDate;
  readonly source: string;
  /** UF, nos estaduais e municipais. */
  readonly uf?: string;
  /** Cidade (`cityKey`), nos municipais. */
  readonly city?: string;
  /** Primeiro ano em que vale. */
  readonly since?: number;
}

const NATIONAL = 'national' as const;

export const HOLIDAY_RULES: readonly HolidayRule[] = [
  // Nacionais: Lei 662/1949 (com a Lei 10.607/2002), Lei 6.802/1980, Lei 9.093/1995 e Lei 14.759/2023.
  { name: 'Confraternização Universal', scope: NATIONAL, date: { month: 1, day: 1 }, source: 'Lei 662/1949' },
  { name: 'Sexta-feira da Paixão', scope: NATIONAL, date: { easterOffset: -2 }, source: 'Lei 9.093/1995' },
  { name: 'Tiradentes', scope: NATIONAL, date: { month: 4, day: 21 }, source: 'Lei 662/1949' },
  { name: 'Dia do Trabalho', scope: NATIONAL, date: { month: 5, day: 1 }, source: 'Lei 662/1949' },
  { name: 'Independência do Brasil', scope: NATIONAL, date: { month: 9, day: 7 }, source: 'Lei 662/1949' },
  { name: 'Nossa Senhora Aparecida', scope: NATIONAL, date: { month: 10, day: 12 }, source: 'Lei 6.802/1980' },
  { name: 'Finados', scope: NATIONAL, date: { month: 11, day: 2 }, source: 'Lei 662/1949' },
  { name: 'Proclamação da República', scope: NATIONAL, date: { month: 11, day: 15 }, source: 'Lei 662/1949' },
  {
    name: 'Dia Nacional de Zumbi e da Consciência Negra',
    scope: NATIONAL,
    date: { month: 11, day: 20 },
    source: 'Lei 14.759/2023',
    since: 2024,
  },
  { name: 'Natal', scope: NATIONAL, date: { month: 12, day: 25 }, source: 'Lei 662/1949' },
  // Alagoas: decretos anuais do Governo do Estado (2024: Decreto 95.021/2023; 2025: Decreto 100.540/2024).
  {
    name: 'São João',
    scope: 'state',
    uf: 'AL',
    date: { month: 6, day: 24 },
    source: 'Lei estadual 5.508/1993 (AL)',
  },
  {
    name: 'São Pedro',
    scope: 'state',
    uf: 'AL',
    date: { month: 6, day: 29 },
    source: 'Lei estadual 5.509/1993 (AL)',
  },
  {
    name: 'Emancipação Política de Alagoas',
    scope: 'state',
    uf: 'AL',
    date: { month: 9, day: 16 },
    source: 'Decreto estadual 68.782/2019 (AL)',
  },
  // Maceió: Lei municipal 1.391/1967, confirmada nos decretos anuais (2026: Decreto 10.234/2025).
  {
    name: 'Corpus Christi',
    scope: 'municipal',
    uf: 'AL',
    city: 'maceio',
    date: { easterOffset: 60 },
    source: 'Lei municipal 1.391/1967 (Maceió)',
  },
  {
    name: 'Nossa Senhora dos Prazeres',
    scope: 'municipal',
    uf: 'AL',
    city: 'maceio',
    date: { month: 8, day: 27 },
    source: 'Lei municipal 1.391/1967 (Maceió)',
  },
  {
    name: 'Nossa Senhora da Conceição',
    scope: 'municipal',
    uf: 'AL',
    city: 'maceio',
    date: { month: 12, day: 8 },
    source: 'Lei municipal 1.391/1967 (Maceió)',
  },
];

/** O nome da cidade para comparar: sem acento, sem caixa e sem espaços nas pontas. */
export const cityKey = (city: string): string =>
  city
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();

const pad = (n: number): string => String(n).padStart(2, '0');

/** O domingo de Páscoa do ano (algoritmo de Meeus/Jones/Butcher, calendário gregoriano). */
export function easterOf(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${String(year)}-${pad(month)}-${pad(day)}`;
}

function dateOf(rule: HolidayRule, year: number): string {
  if ('month' in rule.date) return `${String(year)}-${pad(rule.date.month)}-${pad(rule.date.day)}`;
  const easter = Date.parse(`${easterOf(year)}T00:00:00Z`);
  return new Date(easter + rule.date.easterOffset * 86_400_000).toISOString().slice(0, 10);
}

const appliesTo = (rule: HolidayRule, place: HolidayPlace): boolean => {
  if (rule.scope === 'national') return true;
  if (rule.uf !== place.uf.toUpperCase()) return false;
  return rule.scope === 'state' || rule.city === cityKey(place.city);
};

/** Os feriados do ano no lugar da unidade, em ordem de data (um dia com dois feriados mostra o de maior alcance). */
export function holidaysOf(year: number, place: HolidayPlace): Holiday[] {
  const byDate = new Map<string, Holiday>();
  for (const rule of HOLIDAY_RULES) {
    if ((rule.since !== undefined && year < rule.since) || !appliesTo(rule, place)) continue;
    const date = dateOf(rule, year);
    if (!byDate.has(date)) byDate.set(date, { date, name: rule.name, scope: rule.scope, source: rule.source });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

const cache = new Map<string, Map<string, Holiday>>();

/** O feriado da data (`AAAA-MM-DD`) no lugar da unidade, ou `null`. */
export function holidayOn(date: string, place: HolidayPlace): Holiday | null {
  const year = Number(date.slice(0, 4));
  const key = `${String(year)}|${place.uf.toUpperCase()}|${cityKey(place.city)}`;
  let days = cache.get(key);
  if (!days) {
    days = new Map(holidaysOf(year, place).map((h) => [h.date, h]));
    if (cache.size > 500) cache.clear();
    cache.set(key, days);
  }
  return days.get(date) ?? null;
}

/** A cidade tem regras de feriado municipal? Sem elas, valem os nacionais e os do estado. */
export const hasMunicipalHolidays = (place: HolidayPlace): boolean =>
  HOLIDAY_RULES.some(
    (r) => r.scope === 'municipal' && r.uf === place.uf.toUpperCase() && r.city === cityKey(place.city),
  );
