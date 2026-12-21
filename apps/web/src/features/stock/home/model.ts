import * as C from "@sl/contracts";
import { expiring, linesOf, norm, type Line, type Position } from "../workspace/model";

/** Os três números do topo. Cada um filtra a lista; uma dose pode contar em mais de um, então nunca se somam. */
export const INDICATORS = ["available", "reserved", "soon"] as const;
export type Indicator = (typeof INDICATORS)[number];
export const isIndicator = (v: string | null): v is Indicator => INDICATORS.includes(v as Indicator);

export type FlagCode = "expired" | "blocked" | "minimum" | "soon" | "pending" | "reserved" | "empty" | "regular";
export type Tone = "danger" | "warning" | "info" | "muted" | "success";
export interface Flag {
  code: FlagCode;
  label: string;
  tone: Tone;
}

/** Uma vacina na lista: o saldo de todas as apresentações dela na unidade (ou nas unidades) da consulta. */
export interface VaccineRow {
  id: string;
  name: string;
  /** Uma linha por apresentação, com os lotes. */
  lines: Line[];
  presentations: string[];
  physical: number;
  available: number;
  reserved: number;
  blocked: number;
  expired: number;
  pending: number;
  soon: number;
  /** Validade do próximo lote com dose que ainda pode ser usada. */
  next: string | null;
  nextDays: number | null;
  minimum: number | null;
  belowMinimum: boolean;
  summary?: C.StockCenterRow;
  flags: Flag[];
  search: string;
}

const plural = (n: number, one: string, many: string) =>
  `${new Intl.NumberFormat("pt-BR").format(n)} ${n === 1 ? one : many}`;

function flagsOf(row: Omit<VaccineRow, "flags">): Flag[] {
  const flags: Flag[] = [];
  if (row.expired) flags.push({ code: "expired", label: plural(row.expired, "vencida", "vencidas"), tone: "danger" });
  if (row.belowMinimum)
    flags.push({ code: "minimum", label: `Abaixo do mínimo (${String(row.minimum)})`, tone: "danger" });
  if (row.blocked)
    flags.push({ code: "blocked", label: plural(row.blocked, "bloqueada", "bloqueadas"), tone: "warning" });
  if (row.soon)
    flags.push({ code: "soon", label: `${plural(row.soon, "vence", "vencem")} em 30 dias`, tone: "warning" });
  if (row.pending)
    flags.push({
      code: "pending",
      label: plural(row.pending, "com cadastro pendente", "com cadastro pendente"),
      tone: "info",
    });
  if (flags.length) return flags;
  if (!row.physical) return [{ code: "empty", label: "Sem saldo", tone: "muted" }];
  if (!row.available) return [{ code: "reserved", label: "Todas reservadas", tone: "info" }];
  return [{ code: "regular", label: "Regular", tone: "success" }];
}

/** Bloqueada ou com cadastro pendente não pode ser aplicada: não é a "próxima". */
const usable = (p: Position) => p.available + p.reserved > 0 && p.days !== null && p.days >= 0;

/** A lista por vacina. Junta as apresentações, sem mudar as contas da central (`linesOf`). */
export function vaccineRows(center: C.StockCenter): VaccineRow[] {
  const groups = new Map<string, Line[]>();
  for (const line of linesOf(center)) groups.set(line.vaccine, [...(groups.get(line.vaccine) ?? []), line]);
  return [...groups.entries()]
    .map(([id, lines]) => {
      const sum = (key: "physical" | "available" | "reserved" | "blocked" | "expired" | "pending" | "soon") =>
        lines.reduce((n, l) => n + l[key], 0);
      const first = lines[0]!;
      const next = lines
        .flatMap((l) => l.positions)
        .filter(usable)
        .sort((a, b) => a.days! - b.days!)[0];
      const summary = lines.find((l) => l.summary)?.summary;
      const minimum = summary?.minimum ?? null;
      const available = sum("available");
      const row: Omit<VaccineRow, "flags"> = {
        id,
        name: first.name,
        lines,
        presentations: [...new Set(lines.flatMap((l) => (l.product ? [l.product.tradeName] : [])))],
        physical: sum("physical"),
        available,
        reserved: sum("reserved"),
        blocked: sum("blocked"),
        expired: sum("expired"),
        pending: sum("pending"),
        soon: sum("soon"),
        next: next?.expires ?? null,
        nextDays: next?.days ?? null,
        minimum,
        belowMinimum: minimum !== null && minimum > 0 && available < minimum,
        summary,
        search: norm(
          [...lines.map((l) => l.search), ...lines.flatMap((l) => l.positions.map((p) => p.lot ?? ""))].join(" "),
        ),
      };
      return { ...row, flags: flagsOf(row) };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

export const SORTS = { nome: "Nome", validade: "Próxima validade", disponiveis: "Menos disponíveis" } as const;
export type Sort = keyof typeof SORTS;

/** A lista filtrada e a parte "Sem saldo", que fica fechada até alguém abrir ou a busca encontrar algo nela. */
export function visibleRows(rows: VaccineRow[], filter: Indicator | null, search: string, sort: Sort) {
  const words = norm(search).split(/\s+/).filter(Boolean);
  const found = rows.filter((r) => words.every((w) => r.search.includes(w)) && (!filter || r[filter] > 0));
  const order: Record<Sort, (a: VaccineRow, b: VaccineRow) => number> = {
    nome: () => 0,
    validade: (a, b) => (a.nextDays ?? Infinity) - (b.nextDays ?? Infinity),
    disponiveis: (a, b) => a.available - b.available,
  };
  const sorted = [...found].sort((a, b) => order[sort](a, b) || a.name.localeCompare(b.name, "pt-BR"));
  return { stocked: sorted.filter((r) => r.physical > 0), empty: sorted.filter((r) => r.physical === 0) };
}

/** Os lotes que a linha destaca com o filtro ligado. */
export const inFilter = (p: Position, filter: Indicator | null) =>
  !filter || (filter === "soon" ? expiring(p) : p[filter] > 0);

/** A unidade é de uma Filial com a Matriz na rede: as compras entram pela Matriz (ADR-0054). */
export function headOfficeOf(units: C.SessionContext["units"], unitId: string | undefined): string | null {
  const unit = units.find((u) => u.id === unitId);
  if (!unit) return null;
  const root = `${C.cnpjCompanyRoot(unit.legalEntityCnpj)}0001`;
  if (unit.legalEntityCnpj.startsWith(root)) return null;
  return units.find((u) => u.legalEntityCnpj.startsWith(root))?.name ?? null;
}
