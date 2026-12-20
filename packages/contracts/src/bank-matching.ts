/*
 * (0.78.0, ADR-0059 §4) Sugestões da conciliação: só o par sem dúvida. A API, a tela e a API fictícia usam a mesma conta.
 */

export interface BankMatchLine {
  id: string;
  /** `AAAA-MM-DD`. */
  on: string;
  cents: bigint;
}

export interface BankMatchCandidate {
  key: string;
  on: string;
  /** Com o sinal do banco: entrada positiva, saída negativa. */
  cents: bigint;
  /** Dias entre a data do CRM e a do banco (banco menos CRM) em que os dois ainda são o mesmo dinheiro. */
  from: number;
  to: number;
}

const DAY_MS = 86_400_000;
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** Janelas de data de cada origem, em dias (banco menos CRM). */
export const BANK_MATCH_WINDOWS = {
  /** Lançamento que já está no CRM. */
  movement: { from: -5, to: 5 },
  /** Depósito do cofre a caminho. */
  deposit: { from: 0, to: 10 },
  /** Repasse do cartão: no vencimento ou no primeiro dia útil depois dele. */
  card: { from: 0, to: 5 },
  /** PIX ou transferência do balcão. */
  counter: { from: 0, to: 3 },
  /** Conta a pagar aprovada ou a receber de empresa. */
  title: { from: -5, to: 5 },
} as const satisfies Record<string, { from: number; to: number }>;

/** De onde contar a janela da conta: o PIX e a transferência do balcão, do dia da venda; o resto, do vencimento. */
export const bankTitleMatch = (title: { origin: string; issuedOn: string; dueOn: string | null }) =>
  title.origin === 'counter_pix' || title.origin === 'counter_transfer'
    ? { on: title.issuedOn, ...BANK_MATCH_WINDOWS.counter }
    : { on: title.dueOn ?? title.issuedOn, ...BANK_MATCH_WINDOWS.title };

export const withinBankWindow = (candidate: { on: string; from: number; to: number }, on: string): boolean => {
  const days = daysBetween(candidate.on, on);
  return days >= candidate.from && days <= candidate.to;
};

export interface BankMatch {
  lineId: string;
  key: string;
}

/**
 * Pares sem dúvida: primeiro os do mesmo valor e do mesmo dia, quando a quantidade é igual dos dois lados; depois os que têm um só
 * candidato possível, nos dois sentidos.
 */
export function matchBankLines(
  lines: readonly BankMatchLine[],
  candidates: readonly BankMatchCandidate[],
): BankMatch[] {
  const matches: BankMatch[] = [];
  const usedLines = new Set<string>();
  const usedKeys = new Set<string>();
  const take = (line: BankMatchLine, candidate: BankMatchCandidate) => {
    matches.push({ lineId: line.id, key: candidate.key });
    usedLines.add(line.id);
    usedKeys.add(candidate.key);
  };
  const group = <T extends { cents: bigint }>(items: readonly T[], keyOf: (item: T) => string) => {
    const map = new Map<string, T[]>();
    for (const item of items) {
      const list = map.get(keyOf(item));
      if (list) list.push(item);
      else map.set(keyOf(item), [item]);
    }
    return map;
  };
  const sameDay = (item: { cents: bigint; on: string }) => `${item.cents}|${item.on}`;
  const byDay = group(candidates, sameDay);
  for (const [key, list] of group(lines, sameDay)) {
    const found = byDay.get(key) ?? [];
    if (found.length === list.length) list.forEach((line, i) => take(line, found[i]!));
  }
  const byAmount = group(
    candidates.filter((c) => !usedKeys.has(c.key)),
    (c) => c.cents.toString(),
  );
  const options = new Map<string, BankMatchCandidate[]>();
  const wanted = new Map<string, number>();
  for (const line of lines) {
    if (usedLines.has(line.id)) continue;
    const found = (byAmount.get(line.cents.toString()) ?? []).filter((c) => withinBankWindow(c, line.on));
    options.set(line.id, found);
    for (const c of found) wanted.set(c.key, (wanted.get(c.key) ?? 0) + 1);
  }
  for (const line of lines) {
    const found = options.get(line.id);
    if (found?.length === 1 && wanted.get(found[0]!.key) === 1) take(line, found[0]!);
  }
  return matches;
}

/** Dias sem extrato entre o primeiro e o último dia coberto. */
export function statementGaps(periods: readonly { from: string; to: string }[]): { from: string; to: string }[] {
  const shift = (day: string, by: number) =>
    new Date(Date.parse(`${day}T00:00:00Z`) + by * DAY_MS).toISOString().slice(0, 10);
  const gaps: { from: string; to: string }[] = [];
  let end: string | null = null;
  for (const period of [...periods].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))) {
    if (end !== null && period.from > shift(end, 1)) gaps.push({ from: shift(end, 1), to: shift(period.from, -1) });
    if (end === null || period.to > end) end = period.to;
  }
  return gaps;
}
