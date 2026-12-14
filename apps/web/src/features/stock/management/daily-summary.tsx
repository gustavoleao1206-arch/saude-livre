"use client";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Section, timeLabel } from "../shared";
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
export function DailySummary({
  state,
  timezone,
}: {
  state: { data?: C.StockDailySummary; error?: unknown; loading: boolean; reload: () => void };
  timezone: string;
}) {
  const summary = state.data;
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
                {summary.items.map((item) => (
                  <Link
                    key={item.key}
                    href={targets[item.key]}
                    className="rounded-lg border p-4 focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span className="text-sm">{item.label}</span>
                    <strong className="mt-2 block text-2xl tabular-nums">{integer(item.value)}</strong>
                  </Link>
                ))}
              </div>
              <p className="text-sm">
                {summary.generatedAt ? `Atualizado às ${timeLabel(summary.generatedAt, timezone)}` : "Atualizado às —"}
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
