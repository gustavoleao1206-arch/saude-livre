"use client";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import * as C from "@sl/contracts";
import { Section, timeLabel, dateLabel } from "../shared";
import { ManagementState, integer } from "./common";
const targets: Record<C.StockDailySummaryItemKey, string> = {
  criticalStock: "/estoque/atual",
  expiring30Doses: "/estoque/lotes",
  purchaseRecommended: "/compras/sugestao",
  pendingTransfers: "/estoque/transferencias",
  rupture7d: "/estoque/atual",
  integrityIssues: "/estoque/rotinas",
  registrationPending: "/estoque/cadastro-pendente",
};
const recommendations: Record<C.StockDailySummaryItemKey, [number, string, string]> = {
  integrityIssues: [1, "O saldo pode divergir do histórico.", "Conferir razão"],
  registrationPending: [2, "Doses indisponíveis até a regularização.", "Regularizar agora"],
  criticalStock: [3, "O estoque pode não atender à demanda imediata.", "Conferir saldos"],
  rupture7d: [4, "Risco de falta na próxima semana.", "Rever cobertura"],
  expiring30Doses: [5, "Risco de perda em até 30 dias.", "Conferir validades"],
  pendingTransfers: [6, "Os destinos aguardam reposição.", "Conferir transferências"],
  purchaseRecommended: [7, "A previsão indica necessidade de reposição.", "Revisar sugestões"],
};
export function summaryTarget(key: C.StockDailySummaryItemKey, unit?: string) {
  const path = targets[key];
  if (!unit || key === "integrityIssues") return path;
  switch (key) {
    case "criticalStock":
      return `${path}?unidade=${unit}&situacao=critical,out`;
    case "registrationPending":
      return `${path}?unidade=${unit}&regularizar=1`;
    case "pendingTransfers":
      return `${path}?unidade=${unit}&abertas=1`;
    case "purchaseRecommended":
      return unit === "0" ? path : `${path}?unitId=${unit}`;
    case "rupture7d":
      return `/estoque/assistente?unidade=${unit}&pergunta=rupture_7d`;
    case "expiring30Doses":
      return `${path}?unidade=${unit}&faixa=d0_7,d8_15,d16_30`;
  }
}
export function DailySummary({
  state,
  timezone,
  unit,
}: {
  unit?: string;
  state: { data?: C.StockDailySummary; error?: unknown; loading: boolean; reload: () => void };
  timezone: string;
}) {
  const summary = !state.loading && !state.error ? state.data : undefined;
  const items = [...(summary?.items ?? [])].sort(
    (a, b) => Number(!a.value) - Number(!b.value) || recommendations[a.key][0] - recommendations[b.key][0],
  );
  return (
    <Section title="Resumo do dia">
      <ManagementState {...state} />
      {summary && (
        <>
          {!summary.date ? (
            <p>O resumo do dia sai depois das 6h, quando as rotinas rodarem.</p>
          ) : (
            <>
              <p>{summary.text}</p>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {items.map((item) => (
                  <Link
                    key={item.key}
                    href={summaryTarget(item.key, unit)}
                    className="group flex flex-col gap-2 rounded-xl border p-4 hover:border-primary focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span className="text-sm">{item.label}</span>
                    <strong className="block text-2xl tabular-nums">{integer(item.value)}</strong>
                    {item.value > 0 ? (
                      <>
                        <span className="text-sm text-muted-foreground">{recommendations[item.key][1]}</span>
                        <span className="mt-auto inline-flex items-center gap-1 text-sm font-medium text-link group-hover:underline">
                          {recommendations[item.key][2]}
                          <ArrowUpRight className="size-4" aria-hidden="true" />
                        </span>
                      </>
                    ) : (
                      <span className="text-xs text-muted-foreground">Sem pendências na apuração</span>
                    )}
                  </Link>
                ))}
              </div>
              <p className="text-sm">
                {dateLabel(summary.date)} ·{" "}
                <span>
                  {summary.generatedAt
                    ? `Atualizado às ${timeLabel(summary.generatedAt, timezone)}`
                    : "Atualizado às —"}
                </span>
              </p>
            </>
          )}
          {!!summary.missing.length && (
            <p className="text-sm text-muted-foreground">
              Ainda não rodaram hoje: {summary.missing.map((r) => C.STOCK_ROUTINE_CATALOG[r].label).join(", ")}.
            </p>
          )}
        </>
      )}
      <Link className="inline-block underline" href="/estoque/rotinas">
        Rotinas automáticas
      </Link>
    </Section>
  );
}
