import * as C from "@sl/contracts";
import { reportQueryParams, type ReportsData } from "@/features/reports/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { getMockSession } from "@/mocks/session";

const reportOptions: C.ReportOptions = {
  vaccines: [{ id: "70000000-0000-4000-8000-000000000001", name: "Vacina exemplo A" }],
  packages: [{ id: "70000000-0000-4000-8000-000000000002", name: "Pacote exemplo" }],
};

type ExportEvent = { at: number; code: C.ReportCode; format: C.ReportExportFormat };
const exportsByPerson = new Map<string, ExportEvent[]>();
export function resetReportsMocks() {
  exportsByPerson.clear();
}
const personKey = (session: C.SessionContext) => `${session.tenant.id}:${session.user.id}`;
const allowedUnits = (session: C.SessionContext, permission: C.PermissionCode) =>
  session.units
    .filter(
      (unit) =>
        session.networkPermissions.includes(permission) ||
        (unit.id === session.activeUnitId && session.permissions.includes(permission)),
    )
    .map((unit) => unit.id);
const deny = (code: C.ProblemCode): never => {
  throw new ProblemError(problemFromCode(code));
};

/** Massa agregada e sintética; funciona sem React e sem DOM, inclusive na API fictícia dos E2E. */
export function createReportsMock(session: C.SessionContext): ReportsData {
  const readUnits = allowedUnits(session, "reports.read");
  const exportUnits = session.user.mfaEnrolled ? allowedUnits(session, "reports.export") : [];
  function table(code: C.ReportCode, query: C.ReportQuery): C.ReportTable {
    if (!C.ReportCodeSchema.safeParse(code).success) deny("resource.not_found");
    const parsed = C.reportQuerySchema(code).parse(reportQueryParams(code, query));
    if (!readUnits.length) deny("access.forbidden");
    const unitIds = parsed.unitIds ?? readUnits;
    if (unitIds.some((id) => !readUnits.includes(id))) deny("access.unit_not_allowed");
    const units = session.units.filter((unit) => unitIds.includes(unit.id)).map(({ id, name }) => ({ id, name }));
    const columns = C.reportColumns(code, parsed.groupBy, parsed.compare);
    const measures = C.reportMeasures(code, parsed.groupBy);
    const restricted = !unitIds.every((id) =>
      ["sales.approve", "finance.read"].some((p) => allowedUnits(session, p as C.PermissionCode).includes(id)),
    );
    const generatedAt = "2026-11-28T12:00:00.000Z";
    const date = parsed.from ?? "2026-11-28";
    const labels: Record<string, string> = {
      unit: units[0]?.name ?? "Unidade exemplo",
      vaccine: reportOptions.vaccines[0]!.name,
      dose: "1ª dose",
      lot: "LOTE-EXEMPLO-01",
      reason: C.STOCK_LOSS_REASON_LABELS[parsed.lossReason ?? C.STOCK_LOSS_REASONS[0]!],
      operator: getMockSession("caixa").user.name,
      vaccinator: getMockSession("aplicador").user.name,
      origin: "Avulsa",
      register: "Caixa exemplo",
      status: "Fechado",
      package: reportOptions.packages[0]!.name,
    };
    const values: Record<string, C.ReportCell> = {};
    for (const column of columns) {
      if (restricted && measures.some((m) => m.key === column.key && m.restricted === "cash_review")) {
        values[column.key] = null;
        continue;
      }
      switch (column.type) {
        case "text":
          values[column.key] = labels[column.key] ?? "Exemplo";
          break;
        case "date":
          values[column.key] = column.key === "expiresOn" ? "2026-12-15" : date;
          break;
        case "month":
          values[column.key] = date.slice(0, 7);
          break;
        case "datetime":
          values[column.key] = generatedAt;
          break;
        case "money":
          values[column.key] = column.key.endsWith("Previous") ? "1000.00" : "1250.00";
          break;
        case "signed_money":
          values[column.key] = "-25.50";
          break;
        case "signed_integer":
          values[column.key] = -2;
          break;
        case "percent":
          values[column.key] = column.key.endsWith("Variation") ? 25 : 12.5;
          break;
        default:
          values[column.key] = column.key.endsWith("Previous") ? 1000 : 1250;
      }
    }
    // Mantém a identidade do movimento de estoque na massa demonstrativa.
    if (code === "stock-movement")
      Object.assign(values, {
        opening: 100,
        received: 30,
        applied: 10,
        losses: 2,
        transfers: -2,
        adjustments: -1,
        closing: 115,
      });
    // Um lote com nota e NCM, como o que sai da API.
    if (code === "stock-position" && parsed.groupBy === "lot")
      Object.assign(values, {
        product: "Vacina exemplo A, 1 dose",
        manufacturer: "Laboratório exemplo",
        cnpj: C.formatCnpj(session.units.find((unit) => unit.id === unitIds[0])?.legalEntityCnpj ?? "11222333000181"),
        origin: C.REPORT_STOCK_ORIGIN_LABELS.receipt,
        ncm: "3002.41.20",
        supplier: "Distribuidora exemplo",
        invoices: "1234/1",
        invoiceKeys: C.formatAccessKey("27261111444777000161550010000012341000012343"),
        expiresOn: "2027-06-30",
        onHand: 10,
        unitCost: "125.00",
        cost: "1250.00",
      });
    const compared = parsed.from && parsed.to ? C.reportComparedPeriod(parsed.from, parsed.to, parsed.compare) : null;
    const empty = code === "package-demand";
    const totals = Object.fromEntries(
      columns.map((column) => [
        column.key,
        ["text", "date", "month", "datetime"].includes(column.type) ? null : values[column.key],
      ]),
    );
    return C.ReportTableSchema.parse({
      code,
      title: C.REPORT_CATALOG[code].title,
      generatedAt,
      query: { ...parsed, unitIds, comparedFrom: compared?.from ?? null, comparedTo: compared?.to ?? null },
      units,
      columns,
      rows: empty ? [] : [{ key: `${code}:${parsed.groupBy}`, values }],
      totals: empty ? null : totals,
      notes: code === "expiry" || code === "stock-movement" ? ["Lotes sem custo entram a zero."] : [],
      truncated: false,
    });
  }
  function audited(code: C.ReportCode, query: C.ReportQuery, format: C.ReportExportFormat) {
    const result = table(code, query);
    if (!exportUnits.length) deny("access.forbidden");
    if (result.query.unitIds.some((id) => !exportUnits.includes(id))) deny("access.unit_not_allowed");
    const now = Date.now();
    const events = (exportsByPerson.get(personKey(session)) ?? []).filter((event) => event.at > now - 3600000);
    if (events.length >= C.REPORT_EXPORTS_PER_HOUR)
      throw new ProblemError(
        problemFromCode("report.export_limit_reached", {
          retryAfterSeconds: Math.max(1, Math.ceil((events[0]!.at + 3600000 - now) / 1000)),
        }),
      );
    events.push({ at: now, code, format });
    exportsByPerson.set(personKey(session), events);
    return result;
  }
  return {
    catalog: async () => {
      if (!readUnits.length) deny("access.forbidden");
      return C.ReportCatalogSchema.parse({
        items: C.REPORT_CODES.map((code) => ({ code, unitIds: readUnits, exportUnitIds: exportUnits })),
      });
    },
    options: async () => {
      if (!readUnits.length) deny("access.forbidden");
      return C.ReportOptionsSchema.parse(reportOptions);
    },
    table: async (code, query) => table(code, query),
    print: async (code, query) => audited(code, query, "print"),
    spreadsheet: async (code, query) => audited(code, query, "spreadsheet"),
    exportCsv: async (code, query) => {
      const result = audited(code, query, "csv");
      return {
        fileName: C.reportFileName(result),
        blob: new Blob(
          [
            C.reportToCsv(result, {
              timeZone: session.units.find((u) => u.id === session.activeUnitId)?.timezone ?? "America/Maceio",
              generatedBy: session.user.name,
            }),
          ],
          { type: "text/csv;charset=utf-8" },
        ),
      };
    },
  };
}
