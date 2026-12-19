import * as C from "@sl/contracts";
import { unitsWithPermission } from "@/lib/session/unit-permissions";

export const MANAGEMENT_PERMISSION = "dashboard.management.read";
export const canReadManagement = (session: C.SessionContext) =>
  session.networkPermissions.includes(MANAGEMENT_PERMISSION) || session.permissions.includes(MANAGEMENT_PERMISSION);
export const managementUnits = (session: C.SessionContext) => unitsWithPermission(session, MANAGEMENT_PERMISSION);
export const dimensions: Record<C.DashboardBreakdownDimension, string> = {
  unit: "Unidade",
  vaccine: "Vacina",
  payment_method: "Forma de pagamento",
  category: "Categoria",
  day: "Dia",
};
export const presets = {
  month: "Este mês",
  last_month: "Mês passado",
  days30: "Últimos 30 dias",
  days90: "Últimos 90 dias",
  year: "Este ano",
  custom: "Personalizado",
} as const;
export type Preset = keyof typeof presets;
export const isoDay = (date: Date) => date.toISOString().slice(0, 10);
export const dateLabel = (value: string) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`));
export const formatValue = (value: string | number | null, kind: C.DashboardValueKind) => {
  if (value === null) return "Sem dados";
  const number = Number(value);
  if (kind === "money") return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(number);
  return (
    new Intl.NumberFormat("pt-BR", { maximumFractionDigits: kind === "count" ? 0 : 2 }).format(number) +
    (kind === "percent" ? "%" : "")
  );
};
export function defaultGroup(from: string, to: string): C.DashboardGroup {
  const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  return days <= 31 ? "day" : days <= 90 ? "week" : "month";
}
export function periodFor(preset: Preset, today: string) {
  const end = new Date(`${today}T12:00:00Z`);
  const start = new Date(end);
  if (preset === "last_month") {
    start.setUTCDate(1);
    start.setUTCMonth(start.getUTCMonth() - 1);
    end.setUTCDate(0);
  } else if (preset === "days30" || preset === "days90")
    start.setUTCDate(start.getUTCDate() - (preset === "days30" ? 29 : 89));
  else {
    start.setUTCDate(1);
    if (preset === "year") start.setUTCMonth(0);
  }
  return { from: isoDay(start), to: isoDay(end) };
}
export function readFilters(search: URLSearchParams, today: string, session: C.SessionContext) {
  const period = search.get("period");
  const preset: Preset =
    period && Object.hasOwn(presets, period) ? (period as Preset) : search.has("from") ? "custom" : "month";
  const fallback = periodFor(preset, today);
  const from = C.IsoDateSchema.safeParse(search.get("from"));
  const to = C.IsoDateSchema.safeParse(search.get("to"));
  const dates = { from: from.success ? from.data : fallback.from, to: to.success ? to.data : fallback.to };
  const unitId = search.get("unitId");
  const query: C.DashboardManagementQuery = {
    ...dates,
    ...(unitId && managementUnits(session).some((unit) => unit.id === unitId) ? { unitId } : {}),
    groupBy: C.DashboardGroupSchema.safeParse(search.get("groupBy")).data ?? defaultGroup(dates.from, dates.to),
    compare: C.DashboardComparisonSchema.safeParse(search.get("compare")).data ?? "previous",
  };
  return { preset, query };
}
/** Lista fechada: a URL contém somente filtros agregados, nunca texto livre nem dados da sessão. */
export function filterSearch(query: C.DashboardManagementQuery, preset: Preset) {
  const params = new URLSearchParams({ period: preset });
  for (const key of ["from", "to", "unitId", "groupBy", "compare"] as const) {
    if (query[key]) params.set(key, query[key]);
  }
  return params.toString();
}

/** O que cada indicador conta, quando o nome não basta (ADR-0055). */
export const indicatorHelp: Partial<Record<C.DashboardIndicator, string>> = {
  net_revenue: "Doses aplicadas e serviços do período",
  sales_total: "Vendas confirmadas no período, com dose aplicada ou não",
  customer_advances: "Pago e ainda não aplicado, no fim do período",
};
