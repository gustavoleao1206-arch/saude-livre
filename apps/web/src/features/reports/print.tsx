"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { createReportsData } from "./data";
import {
  defaultReportQuery,
  privacyText,
  queryFromSearch,
  reportPeriod,
  reportTimeZone,
  ReportStatus,
  useReportResource,
} from "./shared";
import { ReportTableView } from "./table";
export function ReportPrintPage({
  code,
  session: validatedSession,
}: {
  code: C.ReportCode;
  session?: C.SessionContext;
}) {
  const contextSession = useSession();
  const session = validatedSession ?? contextSession;
  const search = useSearchParams().toString();
  return (
    <Print
      key={`${code}:${search}:${session.tenant.id}:${session.user.id}`}
      code={code}
      search={search}
      session={session}
    />
  );
}
function Print({
  code,
  search,
  session: initialSession,
}: {
  code: C.ReportCode;
  search: string;
  session: C.SessionContext;
}) {
  // A impressão pertence à consulta e à sessão validadas na entrada, mesmo se o shell sincronizar depois.
  const [session] = useState(initialSession);
  const api = useMemo(() => createReportsData(session), [session]);
  const query = useMemo(
    () => ({ ...defaultReportQuery(code, session), ...queryFromSearch(search) }),
    [code, search, session],
  );
  // A mesma promessa sobrevive à repetição de efeitos do StrictMode. Nunca repetir uma operação auditada.
  const request = useRef<Promise<C.ReportTable> | null>(null);
  const load = useCallback(() => (request.current ??= api.print(code, query)), [api, code, query]);
  const state = useReportResource(load);
  const printed = useRef(false);
  useEffect(() => {
    if (state.data && !printed.current) {
      printed.current = true;
      window.print();
    }
  }, [state.data]);
  const table = state.data;
  const safeSearch = new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)])).toString();
  return (
    <article className="report-print min-w-0 space-y-5 break-words">
      <div className="flex flex-wrap gap-3 print:hidden">
        <Button type="button" disabled={!table} onClick={() => window.print()}>
          Imprimir
        </Button>
        <Button variant="outline" asChild>
          <Link href={`/relatorios/${C.REPORT_CATALOG[code].slug}?${safeSearch}`}>Voltar ao relatório</Link>
        </Button>
      </div>
      <h1 className="text-2xl font-semibold">{table?.title ?? C.REPORT_CATALOG[code].title}</h1>
      <ReportStatus {...state} />
      {table && (
        <>
          <dl className="space-y-1 text-sm">
            <div>
              <dt className="inline font-semibold">Unidades: </dt>
              <dd className="inline">{table.units.map((u) => u.name).join(", ")}</dd>
            </div>
            <div>
              <dt className="inline font-semibold">Período: </dt>
              <dd className="inline">{reportPeriod(table)}</dd>
            </div>
            <div>
              <dt className="inline font-semibold">Agrupamento: </dt>
              <dd className="inline">{C.REPORT_GROUP_LABELS[table.query.groupBy]}</dd>
            </div>
            <div>
              <dt className="inline font-semibold">Comparação: </dt>
              <dd className="inline">
                {C.REPORT_COMPARE_LABELS[table.query.compare]}
                {table.query.comparedFrom &&
                  table.query.comparedTo &&
                  ` (${C.reportDateLabel(table.query.comparedFrom)} a ${C.reportDateLabel(table.query.comparedTo)})`}
              </dd>
            </div>
          </dl>
          <ReportTableView table={table} timeZone={reportTimeZone(session)} />
          <footer className="border-t pt-4 text-sm">
            Gerado por {session.user.name} em {C.reportDateTimeLabel(table.generatedAt, reportTimeZone(session))} · uso
            interno
          </footer>
        </>
      )}
      <p className="text-sm text-muted-foreground">{privacyText}</p>
    </article>
  );
}
