import * as C from "@sl/contracts";
import type { FiscalWithholdingsData } from "@/features/fiscal/data";
import { day, fail, getCommerceStore, parse } from "@/mocks/commerce/store";
import { titleView } from "@/mocks/commerce/titles";
import { getSuppliesStore } from "@/mocks/supplies/store";

/** Retenções do mês (ADR-0057 §6) na API fictícia: saem das baixas não estornadas do Financeiro fictício. */
export function createFiscalWithholdingsMock(session: C.SessionContext): FiscalWithholdingsData {
  const rowsOf = (q: C.FiscalWithholdingQuery, side: (typeof C.WITHHOLDING_SIDES)[number]) => {
    const db = getCommerceStore(session);
    const readable = session.networkPermissions.includes("fiscal.read")
      ? session.units
      : session.units.filter((u) => u.id === session.activeUnitId);
    if (q.unitId && !readable.some((u) => u.id === q.unitId)) {
      fail("validation_failed", "unitId", "Selecione uma unidade em que você pode ver notas");
    }
    const units = readable.filter((u) => !q.unitId || u.id === q.unitId);
    return db.batches
      .filter((b) => b.settledOn.startsWith(q.month) && (b.direction === "payable") === (side === "made"))
      .flatMap((b) => b.lines.map((line) => ({ batch: b, line })))
      .filter(({ line }) => !line.reversed && C.moneyToCents(line.withheld) > 0n)
      .flatMap(({ batch, line }) => {
        const title = db.titles.find((t) => t.id === line.titleId)!;
        const unit = units.find((u) => u.id === title.unitId);
        if (!unit) return [];
        const view = titleView(db, session, title);
        const { kind, id, name } = view.counterparty;
        const cnpj =
          kind === "company"
            ? db.companies.find((c) => c.id === id)?.cnpj
            : kind === "supplier"
              ? getSuppliesStore(session).suppliers.find((s) => s.id === id)?.cnpj
              : null;
        const separated = C.withholdingsCents(line.withholdings);
        return [
          {
            settlementId: line.id,
            titleId: title.id,
            settledOn: batch.settledOn,
            issuedOn: view.issuedOn,
            unit: { id: unit.id, name: unit.name },
            legalEntity: { id: unit.legalEntityId, cnpj: unit.legalEntityCnpj, name: unit.legalEntityName },
            party: { name, cnpj: cnpj ?? null },
            documentNumber: view.documentNumber,
            description: view.description,
            gross: line.principal,
            withheld: line.withheld,
            items: line.withholdings,
            unspecified: C.centsToMoney(C.moneyToCents(line.withheld) - separated),
          },
        ];
      });
  };
  const sideOf = (rows: C.FiscalWithholdingRow[]) => ({
    total: C.centsToMoney(rows.reduce((sum, r) => sum + C.moneyToCents(r.withheld), 0n)),
    totals: C.WITHHOLDING_TAXES.flatMap((tax) => {
      const total = C.withholdingsCents(rows.flatMap((r) => r.items).filter((w) => w.tax === tax));
      return total > 0n ? [{ tax, amount: C.centsToMoney(total) }] : [];
    }),
    unspecified: C.centsToMoney(rows.reduce((sum, r) => sum + C.moneyToCents(r.unspecified), 0n)),
    rows,
    count: rows.length,
  });
  const allowed = <Q extends C.FiscalWithholdingQuery>(q: Q): Q => {
    if (!session.permissions.includes("fiscal.read")) fail("access.forbidden");
    if (q.month > day(session).slice(0, 7)) fail("validation_failed", "month", "Este mês ainda não começou");
    return q;
  };
  return {
    withholdings: async (query) => {
      const q = allowed(parse(C.FiscalWithholdingQuerySchema, query));
      const made = sideOf(rowsOf(q, "made"));
      const [year, month] = q.month.split("-").map(Number) as [number, number];
      const dueOn = new Date(Date.UTC(year, month, 20)).toISOString().slice(0, 10);
      const groups: C.WithholdingTax[][] = [["irrf"], ["csll", "pis", "cofins"], ["inss"], ["iss"]];
      return parse(C.FiscalWithholdingReportSchema, {
        month: q.month,
        suffered: sideOf(rowsOf(q, "suffered")),
        made: {
          ...made,
          due: groups.flatMap((group) => {
            const items = made.totals.filter((t) => group.includes(t.tax));
            if (!items.length) return [];
            return [
              {
                taxes: items.map((t) => t.tax),
                amount: C.centsToMoney(C.withholdingsCents(items)),
                dueOn: group.includes("iss") ? null : dueOn,
              },
            ];
          }),
        },
      });
    },
    downloadWithholdings: async (query) => {
      const q = allowed(parse(C.FiscalWithholdingExportQuerySchema, query));
      if (!session.networkPermissions.includes("fiscal.export")) fail("access.forbidden");
      const rows = rowsOf(q, q.side).map((r) => [r.party.name, r.gross, r.withheld].join(";"));
      return {
        fileName: C.withholdingExportFileName(q.side, q.month, q.format),
        blob: new Blob([["Nome;Bruto;Retido", ...rows].join("\r\n")]),
      };
    },
  };
}
