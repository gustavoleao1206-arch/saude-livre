"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { useStockLocation, validId } from "../center/url";
import * as C from "@sl/contracts";
import { ErrorState } from "@/components/ds/error-state";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/lib/session/session-provider";
import { ProblemError } from "@/lib/api/problem";
import { Filter, Section, SupplyBadge, dateLabel } from "../shared";
import { money, number, percent } from "../center/common";
export { money, number, percent } from "../center/common";
export const cnpjLabel = (value: string) => value.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
export const pctFields = [
  ["taxPct", "Tributos sobre a venda (%)"],
  ["commissionPct", "Comissões (%)"],
  ["otherVariablePct", "Outros custos variáveis (%)"],
  ["targetMarginPct", "Meta de margem de contribuição (%)"],
  ["minimumMarginPct", "Margem mínima (%)"],
] as const;
export function PriceLink() {
  const session = useSession();
  return session.networkPermissions.includes("sales.prices.manage") ? (
    <Link
      href="/vendas/precos"
      className="inline-block rounded py-2 text-sm underline focus-visible:outline-2 focus-visible:outline-ring"
    >
      Alterar na tabela de preços
    </Link>
  ) : null;
}
export function FinancialState({
  state,
  forbidden,
}: {
  state: { loading: boolean; error?: unknown; reload: () => void };
  forbidden?: string;
}) {
  if (state.error)
    return (
      <ErrorState
        onRetry={state.reload}
        title={
          state.error instanceof ProblemError && state.error.code === "access.forbidden"
            ? (forbidden ?? "Você não tem acesso a esta área")
            : undefined
        }
      />
    );
  if (state.loading)
    return (
      <div role="status" aria-label="Carregando resultados" className="grid gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-28 w-full motion-reduce:animate-none" />
        ))}
      </div>
    );
  return null;
}
export function useFinancialFilters() {
  const session = useSession();
  const url = useStockLocation();
  const requested = url.params.get("unitId") ?? url.params.get("unidade");
  const unitId = requested === "0" ? "" : (validId(requested) ?? session.activeUnitId ?? "");
  const periodDays =
    C.StockCenterPeriodSchema.safeParse(url.params.get("periodDays") ?? url.params.get("periodo")).data ??
    C.STOCK_CENTER_DEFAULT_PERIOD;
  function update(fields: Record<string, string>) {
    url.update({
      unitId: unitId || "0",
      periodDays,
      unidade: undefined,
      periodo: undefined,
      vaccineId: undefined,
      from: undefined,
      to: undefined,
      month: undefined,
      ...fields,
    });
  }
  return {
    unitId,
    periodDays,
    setUnitId: (id: string) => update({ unitId: id || "0" }),
    setPeriodDays: (days: C.StockCenterPeriod) => update({ periodDays: days }),
  };
}
export function FinancialFilters({
  filters,
  units,
  children,
}: {
  filters: ReturnType<typeof useFinancialFilters>;
  units: { id: string; name: string }[];
  children?: ReactNode;
}) {
  return (
    <Section title="Filtros">
      <div className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Filter
          label="Unidade"
          value={filters.unitId}
          onChange={filters.setUnitId}
          options={{ "": "Todas as unidades", ...Object.fromEntries(units.map((u) => [u.id, u.name])) }}
        />
        <Filter
          label="Período"
          value={filters.periodDays}
          onChange={(v) => filters.setPeriodDays(C.StockCenterPeriodSchema.parse(v))}
          options={Object.fromEntries(C.STOCK_CENTER_PERIODS.map((p) => [p, `${p} dias`]))}
        />
        {children}
      </div>
    </Section>
  );
}
export function Scope({
  data,
}: {
  data: { from: string; to: string; units: { id: string; name: string }[]; consolidated: boolean };
}) {
  return (
    <p className="text-sm text-muted-foreground">
      {dateLabel(data.from)} a {dateLabel(data.to)} · {data.consolidated ? "Consolidado · " : ""}
      {data.units.map((u) => u.name).join(", ")}
    </p>
  );
}
export function Value({
  value,
  kind = "money",
  reason,
}: {
  value: string | number | null;
  kind?: "money" | "cost" | "percent" | "number";
  reason?: string;
}) {
  if (value === null)
    return (
      <span title={reason}>
        —<span className="sr-only"> {reason || "Não informado pela API"}</span>
      </span>
    );
  const label =
    kind === "percent"
      ? percent(Number(value))
      : kind === "number"
        ? number(Number(value))
        : money(String(value), kind === "cost");
  return (
    <span className="tabular-nums">
      {label}
      {Number(value) < 0 && (
        <span className="ml-2 inline-block rounded border border-danger/40 px-1 text-xs text-danger">
          Alerta: negativo
        </span>
      )}
    </span>
  );
}
export function Notes({ notes }: { notes: string[] }) {
  return (
    <Section title="Sobre estas contas">
      {notes.length ? (
        <ul className="list-disc space-y-2 pl-5 text-sm">
          {notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      ) : (
        <p className="text-sm">Nenhuma nota adicional informada pela API.</p>
      )}
    </Section>
  );
}
export function Realized({ data, notes }: { data: C.StockRealized; notes: string[] }) {
  const entries = [
    ["doses", "Doses vendidas", "number"],
    ["singleDoses", "Doses avulsas", "number"],
    ["packageDoses", "Doses de pacote", "number"],
    ["revenue", "Receita", "money"],
    ["cmv", "CMV", "money"],
    ["cardFees", "Taxa do cartão", "money"],
    ["taxes", "Tributos", "money"],
    ["commissions", "Comissões", "money"],
    ["otherVariable", "Outros custos", "money"],
    ["grossProfit", "Lucro bruto", "money"],
    ["contribution", "Contribuição", "money"],
    ["grossMarginPct", "Margem bruta", "percent"],
    ["contributionMarginPct", "Margem de contribuição", "percent"],
  ] as const;
  return (
    <dl className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {entries.map(([key, label, kind]) => (
        <div key={key} className="min-w-0 rounded-lg border bg-card p-3">
          <dt className="text-sm text-muted-foreground">
            {label} {["taxes", "commissions", "otherVariable"].includes(key) && <SupplyBadge>Estimativa</SupplyBadge>}
          </dt>
          <dd className="mt-2 text-lg font-semibold">
            <Value value={data[key]} kind={kind} reason={notes.join(" ")} />
          </dd>
          {/* Dentro de <dl> o grupo só pode ter <dt> e <dd> (axe: definition-list). */}
          {["taxes", "commissions", "otherVariable"].includes(key) && (
            <dd className="mt-1 text-xs text-muted-foreground">Pelas alíquotas cadastradas do CNPJ.</dd>
          )}
        </div>
      ))}
    </dl>
  );
}
