import type { PackageCoverage } from '@sl/contracts';

/** A agenda é a fonte de consumo datado. O saldo sem compromisso não se repete em cada dia. */
export type AgendaDemand = {
  date: string;
  at: Date;
  reservedLot: string | null;
  doses: number;
};
export type AvailableLot = {
  id: string;
  /** Início do dia seguinte ao último dia de validade no fuso da unidade. */
  until: Date;
  free: number;
  reserved: number;
  /** Sobras abertas já incluídas no saldo físico, inclusive as que venceram. */
  vials: { until: Date; doses: number }[];
};
export type TimedSupply = { date: string; doses: number };
type CoverageUnit = PackageCoverage['units'][number];
type Day = CoverageUnit['days'][number];
type Counts = Omit<Day, 'date'>;
type Batch = { until: number; doses: number };
type Queue = { batches: Batch[]; next: number };
const zero = (): Counts => ({
  scheduled: 0,
  reserved: 0,
  fromFreeStock: 0,
  missing: 0,
  fromOrders: 0,
  projectedMissing: 0,
});
function sum(target: Counts, source: Counts) {
  target.scheduled += source.scheduled;
  target.reserved += source.reserved;
  target.fromFreeStock += source.fromFreeStock;
  target.missing += source.missing;
  target.fromOrders += source.fromOrders;
  target.projectedMissing += source.projectedMissing;
}
function soonest(a: string | null, b: string | null): string | null {
  return !a || (b && b < a) ? b : a;
}

function inventory(lots: AvailableLot[], agenda: AgendaDemand[], now: number) {
  const byLot = new Map<string, Queue & { reserved: number }>();
  for (const lot of lots) {
    const limit = lot.until.getTime();
    if (limit <= now) continue;
    // A reserva é por lote e não por frasco. O físico sem bloqueios contém as duas parcelas.
    let physical = lot.free + lot.reserved;
    const batches: Batch[] = [];
    for (const vial of [...lot.vials].sort((a, b) => a.until.getTime() - b.until.getTime())) {
      const doses = Math.min(physical, Math.max(0, vial.doses));
      const until = Math.min(limit, vial.until.getTime());
      if (until > now && doses) batches.push({ until, doses });
      physical -= doses;
      if (!physical) break;
    }
    if (physical > 0) batches.push({ until: limit, doses: physical });
    byLot.set(lot.id, { batches, next: 0, reserved: lot.reserved });
  }
  // As reservas próprias têm preferência dentro do lote. Uma reserva de hoje usa a sobra
  // aberta se ela servir. Uma de amanhã pode exigir a dose lacrada do mesmo lote.
  const held = agenda.map((visit) => {
    const lot = visit.reservedLot ? byLot.get(visit.reservedLot) : undefined;
    if (!lot || !lot.reserved) return 0;
    const count = assign(lot, Math.max(now, visit.at.getTime()), Math.min(lot.reserved, visit.doses));
    lot.reserved -= count;
    return count;
  });
  const free: Queue = { batches: [], next: 0 };
  for (const lot of byLot.values()) {
    // O que continua reservado (inclusive fora do período) não volta a ficar livre.
    // Uma sobra sem validade para a reserva futura pode servir a uma consulta anterior.
    let left = lot.batches.reduce((n, b) => n + b.doses, 0) - lot.reserved;
    for (const batch of lot.batches) {
      if (left <= 0) break;
      const doses = Math.min(left, batch.doses);
      if (doses) free.batches.push({ until: batch.until, doses });
      left -= doses;
    }
  }
  free.batches.sort((a, b) => a.until - b.until);
  return { free, held };
}

function assign(stock: Queue, at: number, doses: number): number {
  let needed = doses;
  while (needed > 0 && stock.next < stock.batches.length) {
    const batch = stock.batches[stock.next]!;
    if (batch.until <= at) {
      stock.next++;
      continue;
    }
    const used = Math.min(batch.doses, needed);
    batch.doses -= used;
    needed -= used;
    if (!batch.doses) stock.next++;
  }
  return doses - needed;
}

/**
 * Cobertura cronológica por vacina e local. Compromissos anteriores ao filtro consomem a sua
 * parte antes do período. A agenda já veio sem duplicatas de direito e sem aplicações efetivadas.
 * Nenhuma projeção participa do estoque físico ou das reservas. Chegadas posteriores não corrigem
 * uma falta anterior. A leitura não cria movimentos de estoque.
 */
export function coverAgenda(input: {
  unitId: string;
  unitName: string;
  withoutDate: number;
  now: Date;
  from: string;
  to: string;
  lots: AvailableLot[];
  agenda: AgendaDemand[];
  orders: TimedSupply[];
}): { coverage: CoverageUnit; available: number } {
  const { now, lots, unitId, unitName, withoutDate, from, to } = input;
  const agenda = input.agenda.filter((r) => r.date <= to).sort((a, b) => a.at.getTime() - b.at.getTime());
  const { free, held } = inventory(lots, agenda, now.getTime());
  const available = free.batches.reduce((n, batch) => n + batch.doses, 0);
  const orders = [...input.orders].sort((a, b) => a.date.localeCompare(b.date));
  const days = new Map<string, Day>();
  let nextOrder = 0;
  let expected = 0;
  for (const [index, row] of agenda.entries()) {
    const at = Math.max(row.at.getTime(), now.getTime());
    const reserved = held[index]!;
    const fromFreeStock = assign(free, at, row.doses - reserved);
    const missing = row.doses - reserved - fromFreeStock;
    while (nextOrder < orders.length && orders[nextOrder]!.date <= row.date) {
      expected += orders[nextOrder]!.doses;
      nextOrder++;
    }
    const fromOrders = Math.min(missing, expected);
    expected -= fromOrders;
    if (row.date < from) continue;
    const day = days.get(row.date) ?? { date: row.date, ...zero() };
    sum(day, {
      scheduled: row.doses,
      reserved,
      fromFreeStock,
      missing,
      fromOrders,
      projectedMissing: missing - fromOrders,
    });
    days.set(row.date, day);
  }
  const coverage: CoverageUnit = {
    unitId,
    unitName,
    withoutDate,
    ...zero(),
    days: [...days.values()],
    firstShortage: null,
    firstProjectedShortage: null,
  };
  for (const day of coverage.days) {
    sum(coverage, day);
    if (day.missing > 0) coverage.firstShortage ??= day.date;
    if (day.projectedMissing > 0) coverage.firstProjectedShortage ??= day.date;
  }
  return { coverage, available };
}

/** A falta é a soma por unidade. A sobra de outra filial não equivale a transferência recebida. */
export function combineCoverage(units: CoverageUnit[]): PackageCoverage {
  const combined: PackageCoverage = {
    units,
    withoutDate: 0,
    firstShortage: null,
    firstProjectedShortage: null,
    ...zero(),
  };
  for (const unit of units) {
    sum(combined, unit);
    combined.withoutDate += unit.withoutDate;
    combined.firstShortage = soonest(combined.firstShortage, unit.firstShortage);
    combined.firstProjectedShortage = soonest(combined.firstProjectedShortage, unit.firstProjectedShortage);
  }
  return combined;
}
