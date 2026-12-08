"use client";
import { useCallback } from "react";
import { ErrorState } from "@/components/ds/error-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Filter, useLoad, useStock } from "../shared";
import { useStockLocation, validId } from "../center/url";
export { number, money, focusClass } from "../center/common";
import { number as formatNumber } from "../center/common";
/** "1 dose", "2 doses": a quantidade com a palavra no singular ou no plural. */
export const count = (n: number, one: string, many: string) => `${formatNumber(n)} ${n === 1 ? one : many}`;
export function AutomationState({ state }: { state: { loading: boolean; error?: unknown; reload: () => void } }) {
  if (state.error) return <ErrorState onRetry={state.reload} />;
  if (state.loading)
    return (
      <div role="status" aria-label="Carregando dados do estoque" className="grid gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-24 w-full motion-reduce:animate-none" />
        ))}
      </div>
    );
  return null;
}
export function useAutomationFilters() {
  const context = useStock();
  const url = useStockLocation();
  const unitId = url.params.get("unidade") === "0" ? undefined : (validId(url.params.get("unidade")) ?? context.unitId);
  const vaccineId = validId(url.params.get("vacina"));
  const options = useLoad(useCallback(() => context.stock.center({ periodDays: "30" }), [context.stock]));
  return { ...context, url, unitId, vaccineId, options };
}
export function AutomationFilters({ filters }: { filters: ReturnType<typeof useAutomationFilters> }) {
  const { options, unitId, vaccineId, url } = filters;
  const units = options.data?.scope.units ?? [];
  return (
    <>
      <AutomationState state={options} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Filter
          label="Unidade"
          value={unitId ?? "0"}
          onChange={(v) => url.update({ unidade: v })}
          options={{
            ...(units.length > 1 ? { "0": "Todas as unidades" } : {}),
            ...Object.fromEntries(units.map((u) => [u.id, u.name])),
          }}
        />
        <Filter
          label="Vacina"
          value={vaccineId ?? ""}
          onChange={(v) => url.update({ vacina: v })}
          options={{
            "": "Todas as vacinas",
            ...Object.fromEntries((options.data?.rows ?? []).map((r) => [r.vaccineId, r.vaccineName])),
          }}
        />
      </div>
    </>
  );
}
