"use client";
import Link from "next/link";
import { useCallback, useEffect, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Filter, Section, useLoad, useStock, timeLabel, formatMoney, dateLabel } from "../shared";
import { useStockLocation, validId } from "./url";

export const number = (value: number | null) =>
  value === null ? "—" : new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(value);
/** "1 dose", "2 doses": a quantidade com a palavra no singular ou no plural. */
export const count = (n: number, one: string, many: string) => `${number(n)} ${n === 1 ? one : many}`;
export const percent = (value: number | null) =>
  value === null
    ? "—"
    : `${new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value)} %`;
export const money = (value: string | null, unitCost = false) =>
  value === null ? "—" : formatMoney(value, unitCost ? 4 : 2);
export const day = (value: string | null) => (value === null ? "—" : dateLabel(value));
export const focusClass = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

export function useAutoRefresh(reload: () => void, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const interval = window.setInterval(() => {
      if (document.visibilityState !== "hidden") reload();
    }, 60_000);
    const visible = () => {
      if (document.visibilityState === "visible") reload();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [reload, enabled]);
}

export function useCenter(autoRefresh = true) {
  const context = useStock();
  const url = useStockLocation();
  const period = C.StockCenterPeriodSchema.safeParse(url.params.get("periodo"));
  const periodDays = period.success ? period.data : C.STOCK_CENTER_DEFAULT_PERIOD;
  // 0 identifica a consulta de todas as unidades; ausência significa unidade ativa.
  const unitId = url.params.get("unidade") === "0" ? undefined : (validId(url.params.get("unidade")) ?? context.unitId);
  const data = useLoad(
    useCallback(() => context.stock.center({ unitId, periodDays }), [context.stock, unitId, periodDays]),
  );
  const availableUnits = useLoad(
    useCallback(() => context.stock.center({ periodDays: "90" }).then((r) => r.scope.units), [context.stock]),
  );
  useAutoRefresh(data.reload, autoRefresh);
  const href = (path: string, filters: Record<string, string> = {}) => {
    const params = new URLSearchParams({ unidade: unitId ?? "0", periodo: periodDays, ...filters });
    return `${path}?${params}`;
  };
  return {
    ...context,
    activeUnitId: context.unitId,
    unitId,
    periodDays,
    url: {
      ...url,
      update: (values: Record<string, string | undefined>, replace = false) =>
        url.update({ unidade: unitId ?? "0", periodo: periodDays, ...values }, replace),
    },
    data,
    availableUnits,
    href,
  };
}
export type CenterContext = ReturnType<typeof useCenter>;
export function CenterFilters({
  center,
  children,
  onRefresh,
}: {
  center: CenterContext;
  children?: ReactNode;
  onRefresh?: () => void;
}) {
  const { data, availableUnits, session, unitId, periodDays, url } = center;
  const units = availableUnits.data ?? data.data?.scope.units ?? [];
  const timezone = session.units.find((u) => u.id === unitId)?.timezone ?? center.timezone;
  return (
    <Section title="Filtros">
      <div className="grid min-w-0 items-end gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Filter
          label="Unidade"
          value={unitId ?? "0"}
          onChange={(value) => url.update({ unidade: value })}
          options={{
            ...(units.length > 1 ? { "0": "Todas as unidades" } : {}),
            ...Object.fromEntries(units.map((u) => [u.id, u.name])),
          }}
        />
        <Filter
          label="Período"
          value={periodDays}
          onChange={(value) => url.update({ periodo: value })}
          options={Object.fromEntries(C.STOCK_CENTER_PERIODS.map((p) => [p, `${p} dias`]))}
        />
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="outline"
            onClick={() => {
              data.reload();
              if (availableUnits.error) availableUnits.reload();
              onRefresh?.();
            }}
            disabled={data.loading}
          >
            Atualizar
          </Button>
          <p className="text-xs text-muted-foreground" role="status">
            {data.loading
              ? data.data
                ? "Atualizando…"
                : "Carregando dados…"
              : data.data
                ? `Atualizado às ${timeLabel(data.data.scope.generatedAt, timezone)}`
                : ""}
          </p>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        Saída média dos últimos {periodDays} dias. Atualização automática a cada 60 segundos.
      </p>
      {!!availableUnits.error && (
        <p className="text-sm text-muted-foreground">
          Não foi possível consultar as demais unidades. Use Atualizar para tentar de novo.
        </p>
      )}
      {children}
    </Section>
  );
}
export function CenterState({
  state,
  layout = "cards",
}: {
  state: { data?: unknown; error?: unknown; loading: boolean; reload: () => void };
  layout?: "cards" | "table" | "compact";
}) {
  if (state.error)
    return (
      <div role="alert" className="surface space-y-3 border-danger/40 p-6">
        <h2 className="font-semibold">Não foi possível carregar os dados</h2>
        <p className="text-sm text-muted-foreground">Tente de novo para atualizar esta seleção.</p>
        <Button variant="outline" onClick={state.reload}>
          Tentar de novo
        </Button>
      </div>
    );
  if (state.loading && !state.data)
    return (
      <div
        role="status"
        aria-label="Carregando dados do estoque"
        className={layout === "cards" ? "grid gap-4 sm:grid-cols-3" : "space-y-3"}
      >
        {Array.from({ length: layout === "compact" ? 2 : 6 }, (_, i) => (
          <Skeleton
            key={i}
            className={`${layout === "cards" ? "h-28" : layout === "table" ? "h-14" : "h-8"} w-full motion-reduce:animate-none`}
          />
        ))}
      </div>
    );
  return null;
}
export function Metric({ label, value, href, help }: { label: string; value: string; href?: string; help?: string }) {
  const content = (
    <>
      <h3 className="text-sm font-medium text-muted-foreground">{label}</h3>
      <p className="mt-3 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      {help && <p className="mt-2 text-xs text-muted-foreground">{help}</p>}
    </>
  );
  const className = `min-w-0 rounded-xl border bg-card p-4 shadow-sm ${focusClass}`;
  return href ? (
    <Link href={href} className={`${className} hover:border-primary hover:bg-muted/40`}>
      {content}
      <span className="sr-only"> · Ver detalhes</span>
    </Link>
  ) : (
    <div className={className}>{content}</div>
  );
}
export function Levels({ row }: { row: C.StockCenterRow }) {
  const colors = {
    out: "bg-danger-soft text-danger",
    critical: "bg-danger-soft text-danger",
    low: "bg-warning-soft text-warning",
    healthy: "bg-success-soft text-success",
    excess: "bg-info-soft text-info",
  };
  return (
    <span className="flex flex-wrap gap-1.5">
      <span className={`rounded-md px-2 py-1 text-xs font-medium ${colors[row.level]}`}>
        {C.STOCK_LEVEL_LABELS[row.level]}
      </span>
      {row.flags.map((flag) => (
        <span key={flag} className="rounded-md border px-2 py-1 text-xs">
          {flag === "expired" || flag === "quarantine" || flag === "registration_pending" ? "⚠ " : ""}
          {C.STOCK_FLAG_LABELS[flag]}
        </span>
      ))}
    </span>
  );
}
export function EmptySelection({ onClear, lots = false }: { onClear: () => void; lots?: boolean }) {
  return (
    <div className="surface space-y-3 p-8 text-center">
      <p className="font-medium">{lots ? "Nenhum lote nesta seleção" : "Nenhuma vacina nesta seleção"}</p>
      <Button variant="outline" onClick={onClear}>
        Limpar filtros
      </Button>
    </div>
  );
}
