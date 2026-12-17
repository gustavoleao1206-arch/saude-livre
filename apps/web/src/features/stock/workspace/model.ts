import * as C from "@sl/contracts";
export const labels = {
  all: "Todas",
  available: "Disponíveis",
  empty: "Sem estoque",
  low: "Estoque baixo",
  soon: "A vencer",
  expired: "Vencidas",
  pending: "Pendentes",
  blocked: "Bloqueadas",
  physical: "Doses físicas",
  reserved: "Reservadas",
  cost: "Com custo",
  missing: "Sem custo",
  unknown: "Sem validade",
};
export type FilterName = keyof typeof labels;
export type Product = C.StockWorkspace["products"][number];
export type Position = {
  id: string;
  unit: string;
  lot: string | null;
  expires: string | null;
  days: number | null;
  physical: number;
  available: number;
  reserved: number;
  blocked: number;
  pending: number;
  expired: number;
  cost: string | null;
};
export type Line = {
  key: string;
  vaccine: string;
  name: string;
  product: Product | null;
  positions: Position[];
  summary?: C.StockCenterRow;
  physical: number;
  available: number;
  reserved: number;
  pending: number;
  blocked: number;
  expired: number;
  soon: number;
  unknown: number;
  missing: number;
  next: string | null;
  cost: string | null;
  search: string;
};
export const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
export const expiring = (p: Position) =>
  p.physical > p.expired && p.days !== null && p.days >= 0 && p.days <= C.STOCK_CENTER_RULES.expiringDays;
export function linesOf(center: C.StockCenter) {
  const { workspace: w } = center;
  if (!w) return [];
  const names = new Map(w.catalog.map((v) => [v.id, v.name]));
  const summary = new Map((center.vaccines.length ? center.vaccines : center.rows).map((s) => [s.vaccineId, s]));
  for (const s of summary.values()) names.set(s.vaccineId, s.vaccineName);
  const rows = new Map<string, Line>();
  const products = new Map(w.products.map((p) => [p.id, p]));
  const present = new Set<string>();
  function add(vaccine: string, product: Product | null, p?: Position) {
    if (p) present.add(vaccine);
    const key = product?.id ?? vaccine;
    if (!rows.has(key)) {
      const name = names.get(vaccine) ?? "Vacina sem identificação";
      const search = norm(
        [name, product?.manufacturer, product?.tradeName, product?.gtin, ...(product?.codes ?? [])].join(" "),
      );
      rows.set(key, {
        key,
        vaccine,
        name,
        product,
        summary: summary.get(vaccine),
        positions: [],
        physical: 0,
        available: 0,
        reserved: 0,
        pending: 0,
        blocked: 0,
        expired: 0,
        soon: 0,
        unknown: 0,
        missing: 0,
        next: null,
        cost: null,
        search,
      });
    }
    if (p) rows.get(key)!.positions.push(p);
  }
  for (const b of w.lots) {
    add(
      b.lot.product.vaccineId,
      products.get(b.lot.product.id) ?? { ...b.lot.product, gtin: null, codes: [], vialsPerPack: 0 },
      {
        id: b.lot.id,
        unit: b.unitId,
        lot: b.lot.lotNumber,
        expires: b.lot.expiresOn,
        days: b.daysToExpiry,
        physical: b.physical,
        available: b.available,
        reserved: b.reserved,
        pending: 0,
        blocked: b.quarantine,
        expired: b.expired,
        cost: b.money?.costValue ?? null,
      },
    );
  }
  for (const b of w.pending) {
    add(b.vaccineId, null, {
      id: b.id,
      unit: b.unitId,
      lot: b.lotNumber,
      expires: b.expiresOn,
      days: b.daysToExpiry,
      physical: b.doses,
      available: 0,
      reserved: 0,
      pending: b.doses,
      blocked: 0,
      expired: 0,
      cost: b.money?.costValue ?? null,
    });
  }
  // Não se atribui um saldo sem apresentação a um produto do catálogo.
  const noBalance = new Set<string>();
  for (const p of w.products)
    if (names.has(p.vaccineId) && (!present.has(p.vaccineId) || !rows.has(p.vaccineId))) {
      add(p.vaccineId, p);
      noBalance.add(p.vaccineId);
    }
  for (const id of names.keys()) if (!present.has(id) && !noBalance.has(id)) add(id, null);
  for (const row of rows.values()) {
    let cents = 0n;
    row.positions.sort((a, b) => (a.days ?? Infinity) - (b.days ?? Infinity));
    for (const p of row.positions) {
      for (const k of ["physical", "available", "reserved", "pending", "blocked", "expired"] as const) row[k] += p[k];
      if (expiring(p)) row.soon += p.physical - p.expired;
      if (p.days === null) row.unknown += p.physical;
      if (p.days !== null && p.days < 0 && p.pending) row.expired += p.pending;
      if (p.physical > p.expired && p.days !== null && p.days >= 0) row.next ??= p.expires;
      if (p.cost === null) row.missing += p.physical;
      else cents += C.moneyToCents(p.cost);
    }
    row.next ??= row.positions.find((p) => p.expires)?.expires ?? null;
    if (center.scope.financial && row.missing < row.physical) row.cost = C.centsToMoney(cents);
  }
  return [...rows.values()];
}
export function matches(line: Line, f: FilterName) {
  switch (f) {
    case "all":
      return true;
    case "low":
      return !!line.available && (line.summary?.level === "critical" || line.summary?.level === "low");
    case "empty":
      return !line.physical;
    case "cost":
      return line.cost !== null;
    default:
      return line[f] > 0;
  }
}
export function affected(p: Position, f: FilterName) {
  switch (f) {
    case "soon":
      return expiring(p);
    case "expired":
      return p.expired > 0 || (p.days !== null && p.days < 0);
    case "unknown":
      return p.days === null;
    case "missing":
      return p.cost === null;
    case "cost":
      return p.cost !== null;
    case "blocked":
    case "reserved":
    case "pending":
    case "available":
      return p[f] > 0;
    default:
      return true;
  }
}
export function status(row: Line) {
  if (row.expired)
    return [row.expired === row.physical ? "Vencida" : "Há vencidas", "danger", "Conferir lote"] as const;
  if (row.blocked)
    return [row.blocked === row.physical ? "Bloqueada" : "Há bloqueios", "danger", "Ver bloqueio"] as const;
  if (row.pending) return ["Pendente", "warning", "Regularizar"] as const;
  if (!row.physical) return ["Sem estoque", "muted", "Planejar"] as const;
  if (!row.available) return ["Reservada", "info", "Ver reservas"] as const;
  if (row.summary?.level === "critical") return ["Crítica", "danger", "Repor"] as const;
  if (row.soon) return ["A vencer", "warning", "Ver validade"] as const;
  if (row.summary?.level === "low") return ["Estoque baixo", "orange", "Repor"] as const;
  if (row.summary?.level === "excess") return ["Excesso", "violet", "Remanejar"] as const;
  return ["Regular", "success", "Detalhes"] as const;
}
export const colors = {
  danger: "bg-danger-soft text-danger",
  warning: "bg-warning-soft text-warning",
  info: "bg-info-soft text-info",
  muted: "bg-muted text-muted-foreground",
  orange: "bg-orange-100 text-orange-900 dark:bg-orange-950 dark:text-orange-200",
  violet: "bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-200",
  success: "bg-success-soft text-success",
};
export const priorityURL = (unit: string, vaccine?: string, missing = false) =>
  "/estoque/cadastro-pendente?" +
  new URLSearchParams({
    unidade: unit,
    regularizar: "1",
    ...(vaccine ? { vacina: vaccine } : {}),
    ...(missing ? { semCusto: "1" } : {}),
  });
export const unitName = (w: C.StockWorkspace, id: string) => w.units.find((u) => u.id === id)?.name ?? "Unidade";
export const uiScope = (unit?: string, vaccine?: string) =>
  new URLSearchParams({ unidade: unit ?? "0", ...(vaccine ? { vacina: vaccine } : {}) }).toString();
