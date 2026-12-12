"use client";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { problemMessage } from "@/lib/api/problem";
import { StockPage, Section, useLoad, useCursor, Filter, dateTime, formatMoney } from "../shared";
import { day, integer, ManagementState, More, useManagementScope } from "./common";
export function ScheduledReportsPage() {
  return (
    <StockPage title="Relatórios programados">
      <Reports />
    </StockPage>
  );
}
function Reports() {
  const { stock, timezone, anyPermission } = useManagementScope();
  const [kind, setKind] = useState("");
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        stock.scheduledReports({
          kind: kind ? C.StockScheduledReportKindSchema.parse(kind) : undefined,
          cursor,
          limit: 20,
        }),
      [stock, kind],
    ),
  );
  const kinds = C.STOCK_SCHEDULED_REPORT_KINDS.filter(
    (k) => !C.STOCK_SCHEDULED_REPORT_CATALOG[k].costsRequired || anyPermission("stock.costs.read"),
  );
  return (
    <Section title="Relatórios disponíveis">
      <p>Os relatórios ficam no sistema, para ver, imprimir ou baixar.</p>
      <Filter
        label="Tipo de relatório"
        value={kind}
        onChange={setKind}
        options={{
          "": "Todos os tipos",
          ...Object.fromEntries(kinds.map((k) => [k, C.STOCK_SCHEDULED_REPORT_CATALOG[k].label])),
        }}
      />
      <ManagementState loading={list.busy} error={list.error} reload={list.reload} />
      {!list.busy && !list.error && !list.items.length && (
        <p>Nenhum relatório ainda: o semanal sai na segunda-feira e os mensais no dia 1, a partir das 6h.</p>
      )}
      <ul className="grid gap-4 md:grid-cols-2">
        {list.items.map((item) => (
          <li key={item.id} className="space-y-3 rounded-xl border p-4">
            <h3 className="font-semibold">{item.label}</h3>
            <p>
              Período: {day(item.periodFrom)} a {day(item.periodTo)}
            </p>
            <p className="text-sm">
              Gerado em {dateTime(item.generatedAt, timezone)} · {integer(item.rowCount)} linhas
            </p>
            <Link
              className="underline"
              href={`/estoque/relatorios-programados/${item.id}`}
              aria-label={`Abrir ${item.label}`}
            >
              Abrir
            </Link>
          </li>
        ))}
      </ul>
      <More list={list} />
    </Section>
  );
}
export function ScheduledReportPage({ id }: { id: string }) {
  return (
    <div className="print:[&>div>div:first-child]:hidden">
      <StockPage title="Relatório programado">
        <Report id={id} />
      </StockPage>
    </div>
  );
}
export function reportCell(value: string | number | null | undefined, type: C.StockScheduledReportColumn["type"]) {
  if (value === null || value === undefined) return "—";
  switch (type) {
    case "money":
      return formatMoney(String(value));
    case "integer":
      return integer(Number(value));
    case "percent":
      return `${new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Number(value))} %`;
    case "date":
      return day(String(value));
    default:
      return String(value);
  }
}
function Report({ id }: { id: string }) {
  const { stock, timezone, anyPermission } = useManagementScope();
  const state = useLoad(useCallback(() => stock.scheduledReport(id), [stock, id]));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const latch = useRef(false);
  async function download() {
    if (latch.current) return;
    latch.current = true;
    setBusy(true);
    setMessage("");
    try {
      const { blob, fileName } = await stock.exportScheduledReport(id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage("Download do CSV iniciado.");
    } catch (error) {
      setMessage(problemMessage(error));
    } finally {
      latch.current = false;
      setBusy(false);
    }
  }
  const report = state.data;
  return (
    <article className="report-print min-w-0 space-y-5 break-words">
      <div className="print:hidden">
        <Link className="underline" href="/estoque/relatorios-programados">
          Voltar aos relatórios
        </Link>
      </div>
      <ManagementState {...state} />
      {report && (
        <>
          <header className="space-y-2">
            <p className="font-semibold">{report.company}</p>
            <h2 className="text-2xl font-semibold">{report.label}</h2>
            <p>
              Período: {day(report.periodFrom)} a {day(report.periodTo)}
            </p>
            <p>Gerado em {dateTime(report.generatedAt, timezone)}</p>
          </header>
          <div className="space-y-3 print:hidden">
            <div className="flex flex-wrap gap-3">
              <Button variant="outline" onClick={() => window.print()}>
                Imprimir
              </Button>
              {anyPermission("reports.export") && (
                <Button loading={busy} onClick={() => void download()}>
                  Baixar CSV
                </Button>
              )}
            </div>
            <p className="text-sm">O CSV abre no Excel.</p>
            <p role="status" aria-live="polite">
              {message}
            </p>
          </div>
          {report.costsHidden && <p>As colunas de custo não aparecem porque você não tem acesso aos custos.</p>}
          {report.unitsHidden && <p>Algumas unidades ficaram de fora porque você não tem acesso a elas.</p>}
          <div
            role="region"
            aria-label={report.label}
            tabIndex={0}
            className="report-table-region relative max-w-full overflow-x-auto rounded-lg border focus-visible:outline-2 focus-visible:outline-ring"
          >
            <table className="w-full text-sm">
              <caption className="sr-only">{report.label}</caption>
              <thead>
                <tr>
                  {report.columns.map((column) => (
                    <th
                      scope="col"
                      key={column.key}
                      className={`border-b p-3 ${["integer", "money", "percent"].includes(column.type) ? "text-right" : "text-left"}`}
                    >
                      {column.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.rows.map((row, index) => (
                  <tr key={index}>
                    {report.columns.map((column) => (
                      <td
                        key={column.key}
                        className={`border-b p-3 ${["integer", "money", "percent"].includes(column.type) ? "text-right tabular-nums" : "text-left"}`}
                      >
                        {reportCell(row[column.key], column.type)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
              {report.totals && (
                <tfoot>
                  <tr>
                    {report.columns.map((column, index) => (
                      <td
                        key={column.key}
                        className={`border-t p-3 font-semibold ${["integer", "money", "percent"].includes(column.type) ? "text-right tabular-nums" : "text-left"}`}
                      >
                        {index === 0 && <span className="mr-2">Total</span>}
                        {report.totals![column.key] !== undefined || index > 0
                          ? reportCell(report.totals![column.key], column.type)
                          : null}
                      </td>
                    ))}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          {!report.rows.length && <p>Nenhuma linha neste relatório.</p>}
          <ul className="space-y-2 text-sm">
            {report.notes.map((note, index) => (
              <li key={index}>{note}</li>
            ))}
          </ul>
        </>
      )}
    </article>
  );
}
