// (ADR-0062) A consulta da tabela de preços, sem React: busca, filtros, ordem, a diferença do preço novo e a hora de
// reler a tabela. O preço vigente e o agendado vêm prontos da API (`GET /sale-prices/table`), pela mesma regra da venda:
// aqui nada escolhe preço, e nada ausente vira R$ 0,00.
import * as C from "@sl/contracts";
import { formatMoney } from "@/features/purchases/money";

export type PriceSort = { key: "name" | "price" | "validFrom"; dir: "asc" | "desc" };
export const DEFAULT_SORT: PriceSort = { key: "name", dir: "asc" };
export type SourceFilter = "" | C.SalePriceSource;
export type KindFilter = "" | C.SaleItemKind;
export interface PriceFilters {
  query: string;
  source: SourceFilter;
  kind: KindFilter;
}
export const EMPTY_FILTERS: PriceFilters = { query: "", source: "", kind: "" };

export interface PriceRow extends C.SalePriceTableRow {
  /** A segunda linha do nome: as marcas e o fabricante do cadastro; nula quando não acrescenta nada. */
  detail: string | null;
  search: C.CatalogSearchDocument;
}

export const SOURCE_LABELS: Record<C.SalePriceSource, string> = { unit: "Unidade", network: "Rede" };
export const KIND_PLURALS: Record<C.SaleItemKind, string> = {
  vaccine: "Vacinas",
  service: "Serviços",
  package: "Pacotes",
};

/** "R$ 4.321,09" com espaço que não quebra: o símbolo nunca se separa do valor. */
export const priceText = (value: string) => formatMoney(value).replace("R$ ", "R$\u00a0");

/** As marcas (nome comercial) das apresentações ativas e, quando há uma só, o fabricante. */
export function detailOf(row: C.SalePriceTableRow): string | null {
  if (row.itemKind !== "vaccine") return C.SALE_ITEM_KIND_LABELS[row.itemKind];
  const products = row.catalog?.products ?? [];
  const name = C.normalizeCatalogName(row.itemName);
  const brands = [...new Set(products.map((p) => p.tradeName.trim()))].filter(
    (brand) => brand && C.normalizeCatalogName(brand) !== name,
  );
  const makers = [...new Set(products.map((p) => p.manufacturer.trim()).filter(Boolean))];
  const parts: string[] = [];
  if (brands.length)
    parts.push(brands.length > 2 ? `${brands.slice(0, 2).join(", ")} e mais ${brands.length - 2}` : brands.join(", "));
  if (makers.length === 1) parts.push(makers[0]!);
  return parts.length ? parts.join(" · ") : null;
}

export function toRows(table: C.SalePriceTable): PriceRow[] {
  return table.items.map((row) => ({ ...row, detail: detailOf(row), search: C.salePriceSearchDocument(row) }));
}

const cents = (value: string) => {
  const [whole, fraction = ""] = value.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0").slice(0, 2));
};
const collator = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true });

export function filterRows(rows: readonly PriceRow[], filters: PriceFilters): PriceRow[] {
  return rows.filter(
    (row) =>
      (!filters.source ||
        row.current?.source === filters.source ||
        (!row.current && row.scheduled?.source === filters.source)) &&
      (!filters.kind || row.itemKind === filters.kind) &&
      C.matchSalePrice(filters.query, row.search) !== null,
  );
}

/** Nome em ordem alfabética (pt-BR); preço pelo valor; vigência pelo começo. Sem preço vigente, sempre no fim. */
export function sortRows(rows: readonly PriceRow[], sort: PriceSort): PriceRow[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  const value = (row: PriceRow) =>
    sort.key === "price"
      ? row.current
        ? cents(row.current.price)
        : null
      : sort.key === "validFrom"
        ? row.current
          ? Date.parse(row.current.validFrom)
          : null
        : 0;
  return [...rows].sort((a, b) => {
    if (sort.key !== "name") {
      const x = value(a);
      const y = value(b);
      if (x === null || y === null) {
        if (x !== y) return x === null ? 1 : -1;
      } else if (x !== y) return (x - y) * sign;
    }
    const byName = collator.compare(a.itemName, b.itemName);
    return sort.key === "name" ? byName * sign : byName;
  });
}

/** A origem é a mesma em todas as linhas? Então, em telas menores, ela aparece uma vez só. */
export function sharedSource(rows: readonly PriceRow[]): C.SalePriceSource | null {
  const sources = new Set(rows.map((r) => (r.current ?? r.scheduled)?.source));
  return sources.size === 1 ? ([...sources][0] ?? null) : null;
}

export type PriceDelta =
  | { kind: "none" }
  | { kind: "same" }
  | { kind: "change"; amount: string; percent: string | null; reason: string | null };

/**
 * A diferença do preço novo para o atual, em reais e em percentual, sem arredondar o valor guardado. Sem base, ou com
 * base zero, o percentual fica de fora, com o motivo.
 */
export function priceDelta(base: string | null, next: string | null): PriceDelta {
  if (next === null) return { kind: "none" };
  if (base === null)
    return { kind: "change", amount: priceText(next), percent: null, reason: "Sem preço vigente para comparar." };
  const diff = cents(next) - cents(base);
  if (diff === 0) return { kind: "same" };
  const sign = diff > 0 ? "+" : "−";
  const magnitude = Math.abs(diff);
  const amount = `${sign}${priceText(`${String(Math.floor(magnitude / 100))}.${String(magnitude % 100).padStart(2, "0")}`)}`;
  if (cents(base) === 0)
    return { kind: "change", amount, percent: null, reason: "O preço atual é zero: não há percentual." };
  const percent = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
    (Math.abs(diff) / cents(base)) * 100,
  );
  return { kind: "change", amount, percent: `${sign}${percent}%`, reason: null };
}

/** Milissegundos até a próxima troca agendada começar (pela hora do servidor), ou nulo sem troca. */
export function nextChangeDelay(table: C.SalePriceTable, receivedAt = Date.now()): number | null {
  const starts = table.items.flatMap((r) => (r.scheduled ? [Date.parse(r.scheduled.validFrom)] : []));
  if (!starts.length) return null;
  const wait = Math.min(...starts) - Date.parse(table.evaluatedAt);
  // Um segundo depois da vigência, e nunca além do limite do setTimeout.
  return Math.min(Math.max(wait, 0) + 1000 - (Date.now() - receivedAt), 2_147_483_000);
}

/** "21/12/2026" e "18:52", no fuso da unidade. */
export function dateParts(iso: string, timeZone: string) {
  const date = new Date(iso);
  return {
    date: new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone }).format(date),
    time: new Intl.DateTimeFormat("pt-BR", { timeStyle: "short", timeZone }).format(date),
  };
}
