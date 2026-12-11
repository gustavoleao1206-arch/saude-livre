"use client";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ProblemError, problemMessage } from "@/lib/api/problem";
import { Table, Section } from "../shared";
export { number, percent, money, day } from "../center/common";

export function todayIn(timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(),
  );
}
export function recentPeriod(timeZone: string) {
  const to = todayIn(timeZone);
  const start = new Date(`${to}T12:00:00Z`);
  start.setUTCDate(start.getUTCDate() - 89);
  return { from: start.toISOString().slice(0, 10), to };
}
/** Variante sanitária com o texto de recuperação solicitado, sem exibir detalhes sensíveis do erro. */
export function ErrorState({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="surface space-y-3 p-6">
      <h2 className="font-semibold">
        {error instanceof ProblemError && error.code === "access.forbidden"
          ? "Você não tem acesso a estes dados"
          : "Não foi possível carregar os dados"}
      </h2>
      <p className="text-sm text-muted-foreground">{problemMessage(error)}</p>
      <Button variant="outline" onClick={onRetry}>
        Tentar de novo
      </Button>
    </div>
  );
}
export function SanitaryState({ state }: { state: { error?: unknown; loading: boolean; reload: () => void } }) {
  if (state.error) return <ErrorState error={state.error} onRetry={state.reload} />;
  return state.loading ? (
    <div role="status" aria-label="Carregando dados" className="space-y-3">
      <Skeleton className="h-16 w-full motion-reduce:animate-none" />
      <Skeleton className="h-32 w-full motion-reduce:animate-none" />
    </div>
  ) : null;
}
export function DataSection({
  title,
  labels,
  rows,
}: {
  title: string;
  labels: string[];
  rows: { key: string; cells: ReactNode[] }[];
}) {
  return (
    <Section title={title}>
      {rows.length ? (
        <Table caption={title} labels={labels}>
          {rows.map((row) => (
            <tr key={row.key}>
              {row.cells.map((cell, i) => (
                <td key={i}>{cell ?? "—"}</td>
              ))}
            </tr>
          ))}
        </Table>
      ) : (
        <p className="text-sm text-muted-foreground">Nenhum registro neste recorte.</p>
      )}
    </Section>
  );
}
