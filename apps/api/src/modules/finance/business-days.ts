/**
 * Dias úteis bancários (2.4.10): sábado, domingo, feriados nacionais e os dias sem expediente bancário
 * que dependem da Páscoa (segunda e terça de Carnaval, Sexta-feira Santa e Corpus Christi). A data
 * prevista do recebível é estimativa; a baixa usa a data real do extrato.
 *
 * Datas como `Date` à meia-noite UTC (o mesmo formato das colunas DATE lidas pelo Prisma).
 */

const DAY_MS = 86_400_000;

/** Feriados nacionais de data fixa (MM-DD). 20/11 é nacional desde 2024 (Lei 14.759/2023). */
const FIXED = ['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '12-25'] as const;
/** Sem expediente bancário, mas não feriados: véspera de Natal e último dia do ano (decisão 27). */
const NO_BANKING = ['12-24', '12-31'] as const;

const key = (d: Date): string => d.toISOString().slice(5, 10);

export const addDays = (d: Date, days: number): Date => new Date(d.getTime() + days * DAY_MS);

/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher, calendário gregoriano). */
export function easterSunday(year: number): Date {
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
  return new Date(Date.UTC(year, month - 1, day));
}

const movable = new Map<number, Set<string>>();

function movableOf(year: number): Set<string> {
  let days = movable.get(year);
  if (!days) {
    const easter = easterSunday(year);
    days = new Set([-48, -47, -2, 60].map((offset) => addDays(easter, offset).toISOString().slice(0, 10)));
    movable.set(year, days);
  }
  return days;
}

export function isBankHoliday(d: Date): boolean {
  const k = key(d);
  if ((FIXED as readonly string[]).includes(k) || (NO_BANKING as readonly string[]).includes(k)) return true;
  if (k === '11-20' && d.getUTCFullYear() >= 2024) return true;
  return movableOf(d.getUTCFullYear()).has(d.toISOString().slice(0, 10));
}

export function isBusinessDay(d: Date): boolean {
  const weekday = d.getUTCDay();
  return weekday !== 0 && weekday !== 6 && !isBankHoliday(d);
}

/** A própria data, se for dia útil; senão, o dia útil anterior. */
export function previousBusinessDay(d: Date): Date {
  let day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  while (!isBusinessDay(day)) day = addDays(day, -1);
  return day;
}

/** A própria data, se for dia útil; senão, o próximo dia útil. */
export function nextBusinessDay(d: Date): Date {
  let day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  while (!isBusinessDay(day)) day = addDays(day, 1);
  return day;
}
