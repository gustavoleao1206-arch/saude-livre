"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { DashboardManagementData } from "./data";
import { BreakdownTable } from "./management-charts";
import { FilterField, selectClass } from "./management-filters";
import { dateLabel, dimensions } from "./management-shared";
import { ResourceStatus, useManagementResource } from "./management-resource";

export type DetailSelection = { indicator: C.DashboardIndicator; trigger: HTMLElement };
function DetailBody({
  api,
  query,
  indicator,
}: {
  api: DashboardManagementData;
  query: C.DashboardManagementQuery;
  indicator: C.DashboardIndicator;
}) {
  const available = C.DASHBOARD_BREAKDOWNS[indicator] ?? [];
  const [dimension, setDimension] = useState<C.DashboardBreakdownDimension>(available[0] ?? "unit");
  const load = useCallback(
    () => api.breakdown({ from: query.from, to: query.to, unitId: query.unitId, indicator, dimension }),
    [api, query.from, query.to, query.unitId, indicator, dimension],
  );
  const state = useManagementResource(load);
  return (
    <div className="min-w-0 space-y-5 px-4 pb-6">
      <FilterField label="Dimensão">
        <select
          className={selectClass}
          value={dimension}
          onChange={(e) => setDimension(e.target.value as C.DashboardBreakdownDimension)}
        >
          {available.map((key) => (
            <option key={key} value={key}>
              {dimensions[key]}
            </option>
          ))}
        </select>
      </FilterField>
      <ResourceStatus {...state} />
      {state.data && (
        <>
          {!state.data.rows.length && <p role="status">Sem dados no período</p>}
          <BreakdownTable
            data={state.data}
            caption={`Detalhamento de ${C.DASHBOARD_INDICATOR_LABELS[indicator]} por ${dimensions[dimension].toLocaleLowerCase("pt-BR")}`}
          />
        </>
      )}
    </div>
  );
}
export function ManagementDetail({
  api,
  query,
  selection,
  open,
  onOpenChange,
}: {
  api: DashboardManagementData;
  query: C.DashboardManagementQuery;
  selection: DetailSelection | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="overflow-y-auto motion-reduce:animate-none motion-reduce:transition-none data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          selection?.trigger.focus();
        }}
      >
        <SheetHeader className="pr-12">
          <SheetTitle>
            Detalhamento: {selection ? C.DASHBOARD_INDICATOR_LABELS[selection.indicator] : "Indicador"}
          </SheetTitle>
          <SheetDescription>
            {dateLabel(query.from)} a {dateLabel(query.to)} · Valores agregados do período.
          </SheetDescription>
        </SheetHeader>
        {open && selection && (
          <DetailBody key={selection.indicator} api={api} query={query} indicator={selection.indicator} />
        )}
      </SheetContent>
    </Sheet>
  );
}
