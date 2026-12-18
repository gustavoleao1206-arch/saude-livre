"use client";
import { useCallback, useMemo, useRef, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ds/page-header";
import { useSession } from "@/lib/session/session-provider";
import { createReportsData, reportQueryParams, saveReportCsv } from "./data";
import {
  defaultReportQuery,
  privacyText,
  queryFromSearch,
  reportErrorMessage,
  reportTimeZone,
  ReportStatus,
  useReportResource,
} from "./shared";
import { ReportFilters } from "./filters";
import { ReportTableView } from "./table";
import { AccountantPanel, type PurchaseNotes } from "./accountant-panel";
export function ReportPage({ code }: { code: C.ReportCode }) {
  const session = useSession();
  const search = useSearchParams().toString();
  const [notes, setNotes] = useState<PurchaseNotes>(new Map());
  return (
    <Report
      key={`${code}:${search}:${JSON.stringify(session)}`}
      code={code}
      search={search}
      session={session}
      notes={notes}
      setNotes={setNotes}
    />
  );
}
interface NotesProps {
  notes: PurchaseNotes;
  setNotes: (notes: PurchaseNotes) => void;
}
function Report({
  code,
  search,
  session,
  ...notes
}: { code: C.ReportCode; search: string; session: C.SessionContext } & NotesProps) {
  const definition = C.REPORT_CATALOG[code];
  const api = useMemo(() => createReportsData(session), [session]);
  const [attempt, setAttempt] = useState(0);
  const catalog = useReportResource(
    useCallback(() => {
      void attempt;
      return api.catalog();
    }, [api, attempt]),
  );
  const item = catalog.data?.items.find((entry) => entry.code === code);
  const query = useMemo(
    () => ({ ...defaultReportQuery(code, session), ...queryFromSearch(search) }),
    [code, search, session],
  );
  return (
    <div className="min-w-0 space-y-6 break-words">
      <Link
        href="/relatorios"
        className="inline-flex min-h-8 items-center rounded text-sm underline underline-offset-4"
      >
        Todos os relatórios
      </Link>
      <PageHeader title={definition.title} description={definition.description} />
      <ReportStatus {...catalog} />
      {!!catalog.error && (
        <Button variant="outline" onClick={() => setAttempt((v) => v + 1)}>
          Tentar novamente
        </Button>
      )}
      {catalog.data && !item && <p role="status">Nenhum relatório disponível para o seu acesso</p>}
      {item && <ReportResult code={code} session={session} query={query} item={item} search={search} {...notes} />}
      <p className="text-sm text-muted-foreground">{privacyText}</p>
    </div>
  );
}
function ReportResult({
  code,
  session,
  query,
  item,
  search,
  ...notes
}: {
  code: C.ReportCode;
  session: C.SessionContext;
  query: C.ReportQuery;
  item: C.ReportCatalogItem;
  search: string;
} & NotesProps) {
  const api = useMemo(() => createReportsData(session), [session]);
  const router = useRouter();
  const [navigating, startTransition] = useTransition();
  const [attempt, setAttempt] = useState(0);
  const state = useReportResource(
    useCallback(() => {
      void attempt;
      return api.table(code, query);
    }, [api, code, query, attempt]),
  );
  const [exporting, setExporting] = useState(false);
  const exportLock = useRef(false);
  const [notice, setNotice] = useState("");
  const [exportError, setExportError] = useState<unknown>();
  const selected = query.unitIds?.split(",").map((id) => id.trim().toLowerCase()) ?? item.unitIds;
  const canExport = selected.length > 0 && selected.every((id) => item.exportUnitIds.includes(id));
  const exportReason = "Você não tem permissão para exportar em todas as unidades escolhidas.";
  const queryString = state.data ? new URLSearchParams(reportQueryParams(code, query)).toString() : "";
  async function exportCsv() {
    if (exportLock.current || !canExport || !state.data) return;
    exportLock.current = true;
    setExporting(true);
    setNotice("");
    setExportError(undefined);
    try {
      saveReportCsv(await api.exportCsv(code, query));
      setNotice("Arquivo gerado. A exportação fica registrada na auditoria.");
    } catch (error) {
      setExportError(error);
    } finally {
      setExporting(false);
      exportLock.current = false;
    }
  }
  return (
    <>
      <ReportFilters
        code={code}
        session={session}
        item={item}
        query={query}
        error={state.error}
        pending={state.loading || navigating}
        onGenerate={(next) => {
          const target = new URLSearchParams(reportQueryParams(code, next));
          const current = new URLSearchParams(search);
          target.sort();
          current.sort();
          const params = target.toString();
          if (params === current.toString()) setAttempt((v) => v + 1);
          else startTransition(() => router.push(`/relatorios/${C.REPORT_CATALOG[code].slug}?${params}`));
        }}
      />
      <ReportStatus {...state} />
      {state.data && (
        <>
          <div className="space-y-2">
            <h2 className="font-semibold">Resultado dos filtros aplicados</h2>
            <div className="flex flex-wrap gap-3">
              <Button
                type="button"
                variant="outline"
                disabled={!canExport || exporting}
                aria-describedby={!canExport ? "export-reason" : undefined}
                onClick={() => void exportCsv()}
              >
                {exporting ? "Gerando CSV…" : "Baixar CSV (Excel)"}
              </Button>
              {canExport ? (
                <Button asChild variant="outline">
                  <a
                    target="_blank"
                    rel="noopener noreferrer"
                    href={`/relatorios/${C.REPORT_CATALOG[code].slug}/imprimir?${queryString}`}
                  >
                    Imprimir ou salvar em PDF<span className="sr-only"> (nova aba)</span>
                  </a>
                </Button>
              ) : (
                <Button variant="outline" disabled aria-describedby="export-reason">
                  Imprimir ou salvar em PDF
                </Button>
              )}
            </div>
            {!canExport && (
              <p id="export-reason" className="text-sm text-muted-foreground">
                {exportReason}
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              CSV e impressão ficam na auditoria. Limite de 30 por hora por pessoa.
            </p>
            <div aria-live="polite" aria-atomic="true">
              {exporting && <p role="status">Preparando arquivo…</p>}
              {notice && <p role="status">{notice}</p>}
              {!!exportError && (
                <p role="alert" className="text-danger">
                  {reportErrorMessage(exportError)}
                </p>
              )}
            </div>
          </div>
          {code === "stock-position" && (
            <AccountantPanel session={session} query={query} canExport={canExport} {...notes} />
          )}
          <ReportTableView table={state.data} timeZone={reportTimeZone(session)} />
        </>
      )}
    </>
  );
}
