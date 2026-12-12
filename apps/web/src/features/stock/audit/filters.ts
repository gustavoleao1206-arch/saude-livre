import { useSyncExternalStore } from "react";
import * as C from "@sl/contracts";

export type Filters = {
  unitId: string;
  from: string;
  to: string;
  kind: string;
  vaccineId: string;
  lotId: string;
  recordedBy: string;
};
export type FilterErrors = Partial<Record<keyof Filters, string>>;
const navigation = "stock-audit-navigation";
function subscribe(listener: () => void) {
  window.addEventListener("popstate", listener);
  window.addEventListener(navigation, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(navigation, listener);
  };
}
export function useAuditSearch() {
  return useSyncExternalStore(
    subscribe,
    () => window.location.search,
    () => null,
  );
}
export function saveFilters(filters: Filters) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  if (window.location.search === `?${params}`) return false;
  window.history.pushState(null, "", `${window.location.pathname}?${params}`);
  window.dispatchEvent(new Event(navigation));
  return true;
}
export function defaultPeriod(timeZone: string, now: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  const to = `${part("year")}-${part("month")}-${part("day")}`;
  const from = new Date(Date.parse(`${to}T12:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
  return { from, to };
}
export function readFilters(search: string, activeUnitId: string, units: C.SessionUnit[], now: Date): Filters {
  const params = new URLSearchParams(search);
  const unitId = params.get("unitId") ?? activeUnitId;
  const unit = units.find((u) => u.id === unitId) ?? units.find((u) => u.id === activeUnitId)!;
  const period = defaultPeriod(unit.timezone, now);
  return {
    unitId,
    from: params.get("from") ?? period.from,
    to: params.get("to") ?? period.to,
    kind: params.get("kind") ?? "",
    vaccineId: params.get("vaccineId") ?? "",
    lotId: params.get("lotId") ?? "",
    recordedBy: params.get("recordedBy") ?? "",
  };
}
export function queryFor(filters: Filters): C.StockAuditMovementQuery {
  return {
    unitId: filters.unitId === "0" ? undefined : filters.unitId,
    from: filters.from || undefined,
    to: filters.to || undefined,
    kind: (filters.kind || undefined) as C.StockMovementKind | undefined,
    vaccineId: filters.vaccineId || undefined,
    lotId: filters.lotId || undefined,
    recordedBy: filters.recordedBy || undefined,
  };
}
export function validateFilters(filters: Filters, units: C.SessionUnit[]): FilterErrors {
  const errors: FilterErrors = {};
  const parsed = C.StockAuditMovementQuerySchema.safeParse(queryFor(filters));
  if (!parsed.success)
    for (const issue of parsed.error.issues) errors[issue.path[0] as keyof Filters] = "Selecione um valor válido.";
  if (filters.unitId !== "0" && !units.some((u) => u.id === filters.unitId))
    errors.unitId = "Selecione uma unidade com acesso ao estoque.";
  if (!filters.from) errors.from = "Informe a data inicial.";
  if (!filters.to) errors.to = "Informe a data final.";
  if (filters.recordedBy && filters.recordedBy !== "system") errors.recordedBy = "Selecione todos ou só o sistema.";
  if (filters.lotId && filters.unitId === "0") errors.lotId = "Escolha uma unidade para filtrar por lote.";
  if (!errors.from && !errors.to) {
    if (filters.from > filters.to) errors.from = "A data inicial deve ser anterior ou igual à data final.";
    else if ((Date.parse(filters.to) - Date.parse(filters.from)) / 86_400_000 >= C.STOCK_AUDIT_MAX_DAYS)
      errors.from = `O período pode ter no máximo ${C.STOCK_AUDIT_MAX_DAYS} dias, incluindo as datas inicial e final.`;
  }
  return errors;
}
export function permissionsAt(session: C.SessionContext, unit: C.SessionUnit) {
  return unit.permissions ?? (unit.id === session.activeUnitId ? session.permissions : session.networkPermissions);
}
