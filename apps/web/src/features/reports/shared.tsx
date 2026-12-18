"use client";
import { useEffect, useState } from "react";
import * as C from "@sl/contracts";
import { ProblemError, problemMessage, problemRetryAt } from "@/lib/api/problem";

export const privacyText = "Relatórios só com totais: sem nome nem CPF de pacientes.";
export const controlClass =
  "mt-1 block min-h-11 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-foreground";
export const queryKeys = [
  "unitIds",
  "from",
  "to",
  "groupBy",
  "compare",
  "vaccineId",
  "packageId",
  "lossReason",
] as const;
export function queryFromSearch(search: string): C.ReportQuery {
  const params = new URLSearchParams(search);
  return Object.fromEntries(
    queryKeys.filter((key) => params.has(key)).map((key) => [key, params.get(key)!]),
  ) as C.ReportQuery;
}
export function reportTimeZone(session: C.SessionContext) {
  return session.units.find((unit) => unit.id === session.activeUnitId)?.timezone ?? "America/Maceio";
}
export function defaultReportQuery(code: C.ReportCode, session: C.SessionContext): C.ReportQuery {
  const today = C.localDateTimeOf(new Date(), reportTimeZone(session)).date;
  return {
    unitIds: session.activeUnitId,
    groupBy: C.REPORT_CATALOG[code].groups[0],
    compare: "none",
    ...(C.REPORT_CATALOG[code].period === "range" ? { from: C.addDays(today, -29), to: today } : {}),
    ...(C.REPORT_CATALOG[code].period === "as_of" ? { to: today } : {}),
  };
}
export function reportErrorMessage(error: unknown) {
  if (error instanceof ProblemError) {
    if (error.code === "report.export_limit_reached") {
      const at = problemRetryAt(error);
      return `Você chegou ao limite de exportações desta hora.${at ? ` Tente de novo às ${new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(Math.ceil(at.getTime() / 60000) * 60000)}.` : " Tente de novo mais tarde."}`;
    }
    return C.problemCodeInfo(error.code).message;
  }
  return problemMessage(error);
}
export function useReportResource<T>(load: () => Promise<T>) {
  const [result, setResult] = useState<{ source: typeof load; data?: T; error?: unknown }>();
  useEffect(() => {
    let active = true;
    load().then(
      (data) => {
        if (active) setResult({ source: load, data });
      },
      (error: unknown) => {
        if (active) setResult({ source: load, error });
      },
    );
    return () => {
      active = false;
    };
  }, [load]);
  return result?.source === load ? { ...result, loading: false } : { loading: true, data: undefined, error: undefined };
}
export function ReportStatus({ loading, error }: { loading: boolean; error?: unknown }) {
  return (
    <div aria-live="polite" aria-atomic="true">
      {loading && (
        <p role="status" className="rounded-lg border bg-muted p-4">
          Carregando relatório…
        </p>
      )}
      {!!error && (
        <p role="alert" className="rounded-lg border border-danger bg-danger-soft p-4 text-danger">
          {reportErrorMessage(error)}
        </p>
      )}
    </div>
  );
}
export function reportPeriod(table: C.ReportTable) {
  if (C.REPORT_CATALOG[table.code].period === "as_of" && table.query.to)
    return `Posição em ${C.reportDateLabel(table.query.to)}`;
  return table.query.from && table.query.to
    ? `${C.reportDateLabel(table.query.from)} a ${C.reportDateLabel(table.query.to)}`
    : "Situação de agora";
}
