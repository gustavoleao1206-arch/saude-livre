import * as C from "@sl/contracts";
import { reportPeriod } from "./shared";
const number = new Intl.NumberFormat("pt-BR");
const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const percent = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const numeric = (type: C.ReportColumnType) =>
  ["integer", "signed_integer", "money", "signed_money", "percent"].includes(type);
/** Códigos longos: quebrados letra a letra, ninguém confere. */
const wide: Record<string, string> = { cnpj: "whitespace-nowrap", invoiceKeys: "min-w-80", supplier: "min-w-40" };
export function ReportValue({
  column,
  value,
  timeZone,
}: {
  column: C.ReportColumn;
  value: C.ReportCell;
  timeZone: string;
}) {
  if (value === null)
    return (
      <>
        <span aria-hidden="true">—</span>
        <span className="sr-only">sem valor</span>
      </>
    );
  let formatted: string;
  switch (column.type) {
    case "money":
    case "signed_money":
      formatted = money.format(Number(value));
      break;
    case "integer":
    case "signed_integer":
      formatted = number.format(Number(value));
      break;
    case "percent":
      formatted = `${percent.format(Math.abs(Number(value)))}%`;
      break;
    case "date":
      formatted = C.reportDateLabel(String(value));
      break;
    case "month":
      formatted = C.reportMonthLabel(String(value));
      break;
    case "datetime":
      formatted = C.reportDateTimeLabel(String(value), timeZone);
      break;
    default:
      formatted = String(value);
  }
  if (column.key.endsWith("Variation"))
    return (
      <>
        {Number(value) > 0 ? "▲ +" : Number(value) < 0 ? "▼ −" : ""}
        {formatted}
      </>
    );
  return (
    <>
      {column.type === "percent" && Number(value) < 0 ? "−" : ""}
      {formatted}
    </>
  );
}
export function ReportTableView({ table, timeZone }: { table: C.ReportTable; timeZone: string }) {
  return (
    <div className="min-w-0 space-y-4">
      <div
        role="region"
        aria-label={`Tabela: ${table.title}`}
        tabIndex={0}
        // `relative`: sem ela, o texto só para leitor de tela das últimas colunas alarga a página.
        className="report-table-region relative max-w-full overflow-x-auto rounded-lg border bg-card"
      >
        <table className="w-full border-collapse text-sm">
          <caption className="p-4 text-left font-medium">
            {table.title} · {table.units.map((u) => u.name).join(", ")} · {reportPeriod(table)}
          </caption>
          <thead className="bg-muted">
            <tr>
              {table.columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  className={`border-b p-3 align-bottom ${numeric(column.type) ? "text-right" : "text-left"}`}
                >
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row) => (
              <tr key={row.key}>
                {table.columns.map((column) => (
                  <td
                    key={column.key}
                    className={`border-b p-3 ${numeric(column.type) ? "text-right tabular-nums whitespace-nowrap" : "text-left"} ${wide[column.key] ?? ""}`}
                  >
                    <ReportValue column={column} value={row.values[column.key] ?? null} timeZone={timeZone} />
                  </td>
                ))}
              </tr>
            ))}
            {!table.rows.length && (
              <tr>
                <td colSpan={table.columns.length} className="p-6 text-center text-muted-foreground">
                  Nenhum dado no período e nos filtros escolhidos.
                </td>
              </tr>
            )}
          </tbody>
          {table.totals && (
            <tfoot className="bg-muted font-semibold">
              <tr>
                {table.columns.map((column, index) =>
                  index === 0 ? (
                    <th key={column.key} scope="row" className="p-3 text-left">
                      Total
                    </th>
                  ) : (
                    <td
                      key={column.key}
                      className={`p-3 ${numeric(column.type) ? "text-right tabular-nums whitespace-nowrap" : "text-left"}`}
                    >
                      <ReportValue column={column} value={table.totals![column.key] ?? null} timeZone={timeZone} />
                    </td>
                  ),
                )}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <div aria-live="polite">
        {table.truncated && (
          <p className="rounded-md border border-warning bg-warning-soft p-3 text-warning">
            Mostrando as primeiras 20.000 linhas. Restrinja o período ou as unidades.
          </p>
        )}
        {table.notes.length > 0 && (
          <ul aria-label="Notas do relatório" className="mt-3 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {table.notes.map((note, index) => (
              <li key={index}>{note}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
