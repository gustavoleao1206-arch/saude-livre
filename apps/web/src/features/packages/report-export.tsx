"use client";
import { useCallback, useId, useMemo, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { createReportsData, reportQueryParams, saveReportCsv, type ReportsData } from "@/features/reports/data";
import { reportErrorMessage, useReportResource } from "@/features/reports/shared";

type PackageReportCode = "packages" | "package-demand";
export function usePackageReportExport(code: PackageReportCode) {
  const session = useSession();
  const exportApi = useMemo(() => createReportsData(session), [session]);
  const allowed =
    session.permissions.includes("reports.export") || session.networkPermissions.includes("reports.export");
  const catalog = useReportResource(
    useCallback(() => (allowed ? exportApi.catalog() : Promise.resolve({ items: [] })), [exportApi, allowed]),
  );
  return { exportApi, item: allowed ? catalog.data?.items.find((entry) => entry.code === code) : undefined };
}

export function PackageReportExport({
  api,
  code,
  query,
  item,
}: {
  api: ReportsData;
  code: PackageReportCode;
  query: C.ReportQuery;
  item: C.ReportCatalogItem;
}) {
  const reasonId = useId();
  const lock = useRef(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<unknown>();
  const selected = query.unitIds?.split(",").map((id) => id.trim().toLowerCase()) ?? [];
  const canExport = selected.length > 0 && selected.every((id) => item.exportUnitIds.includes(id));
  const queryString = canExport ? new URLSearchParams(reportQueryParams(code, query)).toString() : "";
  async function exportCsv() {
    if (lock.current || !canExport) return;
    lock.current = true;
    setExporting(true);
    setNotice("");
    setError(undefined);
    try {
      saveReportCsv(await api.exportCsv(code, query));
      setNotice("Arquivo gerado. A exportação fica registrada na auditoria.");
    } catch (error) {
      setError(error);
    } finally {
      setExporting(false);
      lock.current = false;
    }
  }
  return (
    <div className="space-y-2">
      <h3 className="font-semibold">Resultado dos filtros aplicados</h3>
      <div className="flex flex-wrap gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={!canExport || exporting}
          aria-describedby={!canExport ? reasonId : undefined}
          onClick={() => void exportCsv()}
        >
          {exporting ? "Gerando CSV…" : "Baixar CSV (Excel)"}
        </Button>
        {canExport ? (
          <Button asChild variant="outline" className="h-auto min-h-11 max-w-full whitespace-normal">
            <a
              target="_blank"
              rel="noopener noreferrer"
              href={`/relatorios/${C.REPORT_CATALOG[code].slug}/imprimir?${queryString}`}
            >
              Imprimir ou salvar em PDF <span className="sr-only">(nova aba)</span>
            </a>
          </Button>
        ) : (
          <Button type="button" variant="outline" disabled aria-describedby={reasonId}>
            Imprimir ou salvar em PDF
          </Button>
        )}
      </div>
      {!canExport && (
        <p id={reasonId} className="text-sm text-muted-foreground">
          Você não tem permissão para exportar em todas as unidades escolhidas.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        CSV e impressão ficam na auditoria. Limite de 30 por hora por pessoa.
      </p>
      <div aria-live="polite" aria-atomic="true">
        {exporting && <p role="status">Preparando arquivo…</p>}
        {notice && <p role="status">{notice}</p>}
        {!!error && (
          <p role="alert" className="text-danger">
            {reportErrorMessage(error)}
          </p>
        )}
      </div>
    </div>
  );
}
