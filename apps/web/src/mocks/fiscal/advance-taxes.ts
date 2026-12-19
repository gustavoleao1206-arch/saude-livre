import * as C from "@sl/contracts";
import type { FiscalAdvanceTaxesData } from "@/features/fiscal/data";
import { advanceEvents, advancePeriod } from "@/mocks/commerce/advances";
import { fail, getCommerceStore, page, parse, unit, type StoredSale } from "@/mocks/commerce/store";
import { noteTaxes, type FiscalDescriptionStore } from "./description";

/** CBS e IBS do pagamento antecipado (ADR-0055 §3) na API fictícia: a conta é a mesma, de `@sl/contracts`. */
const money = C.centsToMoney;
const tax = (t: C.AdvanceTax) => ({ cbs: money(t.cbsCents), ibs: money(t.ibsCents) });
const ZERO: C.AdvanceTax = { cbsCents: 0n, ibsCents: 0n };

export function createFiscalAdvanceTaxesMock(
  session: C.SessionContext,
  db: () => FiscalDescriptionStore,
): FiscalAdvanceTaxesData {
  function visible(unitId?: string): C.SessionContext["units"] {
    if (!session.permissions.includes("fiscal.read")) fail("access.forbidden");
    const readable = session.networkPermissions.includes("fiscal.read")
      ? session.units
      : session.units.filter((u) => u.id === session.activeUnitId);
    if (!unitId) return readable;
    const { legalEntityId } = unit(session, unitId, "fiscal.read");
    return readable.filter((u) => u.legalEntityId === legalEntityId);
  }
  function taxOf(legalEntityId: string) {
    const settings = db().settings.find((s) => s.legalEntityId === legalEntityId)!;
    return (amount: bigint, on: string): C.AdvanceTax | null => {
      const { ibsCbs } = noteTaxes(db(), settings, amount, on);
      return (
        ibsCbs && {
          cbsCents: C.moneyToCents(ibsCbs.cbs.amount),
          ibsCents: C.moneyToCents(ibsCbs.ibsState.amount) + C.moneyToCents(ibsCbs.ibsMunicipal.amount),
        }
      );
    };
  }
  /** O mês de um conjunto de vendas do mesmo CNPJ, e se alguma se moveu nele. */
  function month(sales: StoredSale[], legalEntityId: string, from: string, until: string) {
    const rule = taxOf(legalEntityId);
    const base = { advanced: 0n, supplied: 0n, offset: 0n, cancelled: 0n, balance: 0n, withoutRule: 0n };
    const taxes = { advanced: ZERO, supplied: ZERO, offset: ZERO, cancelled: ZERO, overpaid: ZERO, balance: ZERO };
    let moved = false;
    for (const sale of sales) {
      const days = new Map<string, { net: bigint; revenue: { taxOn: string; cents: bigint }[] }>();
      for (const e of advanceEvents(session, sale)) {
        if (e.on > until) continue;
        const day = days.get(e.on) ?? { net: 0n, revenue: [] };
        days.set(e.on, day);
        day.net += e.received - e.returned;
        if (e.recognized !== 0n) day.revenue.push({ taxOn: e.taxOn, cents: e.recognized });
      }
      const { movements, position } = C.advanceTaxMovements(
        [...days].map(([on, d]) => ({ on, netReceivedCents: d.net, revenue: d.revenue })),
        rule,
      );
      base.balance += position.advanceCents;
      taxes.balance = C.addAdvanceTax(taxes.balance, position);
      for (const m of movements.filter((m) => m.on >= from)) {
        moved = true;
        base.withoutRule += m.withoutRuleCents;
        taxes.overpaid = C.addAdvanceTax(taxes.overpaid, m.overpaid);
        for (const key of ["advanced", "supplied", "offset", "cancelled"] as const) {
          base[key] += m[`${key}Cents`];
          taxes[key] = C.addAdvanceTax(taxes[key], m[key]);
        }
      }
    }
    const taxed = (key: "advanced" | "supplied" | "offset" | "cancelled" | "balance") => ({
      base: money(base[key]),
      ...tax(taxes[key]),
    });
    const view: C.FiscalAdvanceTaxes = {
      advanced: taxed("advanced"),
      supplied: taxed("supplied"),
      offset: taxed("offset"),
      cancelled: taxed("cancelled"),
      overpaid: tax(taxes.overpaid),
      debit: tax(C.advanceTaxDebit(taxes)),
      balance: taxed("balance"),
      withoutRule: money(base.withoutRule),
    };
    return { moved, view };
  }
  const salesOf = (units: C.SessionContext["units"]) =>
    getCommerceStore(session).sales.filter((sale) => sale.confirmed && units.some((u) => u.id === sale.unitId));

  return {
    async advanceTaxes(input) {
      const q = parse(C.FiscalAdvanceTaxQuerySchema, input);
      const units = visible(q.unitId);
      const { from, until } = advancePeriod(session, q.month);
      const entities = new Map(units.map((u) => [u.legalEntityId, u]));
      return parse(C.FiscalAdvanceTaxSummarySchema, {
        month: q.month,
        until,
        testYear: C.isFiscalTestYear(q.month),
        entities: [...entities.values()].map((u) => ({
          legalEntity: { id: u.legalEntityId, cnpj: u.legalEntityCnpj, name: u.legalEntityName },
          ...month(salesOf(units.filter((v) => v.legalEntityId === u.legalEntityId)), u.legalEntityId, from, until)
            .view,
        })),
      });
    },
    async advanceTaxSales(input) {
      const q = parse(C.FiscalAdvanceTaxSaleQuerySchema, input);
      const units = visible(q.unitId);
      const { from, until } = advancePeriod(session, q.month);
      const rows = salesOf(units)
        .map((sale) => ({ sale, ...month([sale], sale.legalEntityId, from, until) }))
        .filter((row) => row.moved)
        .sort((a, b) => b.sale.number! - a.sale.number! || b.sale.id.localeCompare(a.sale.id))
        .map(({ sale, view }) => ({
          id: sale.id,
          sale: { id: sale.id, number: sale.number! },
          unit: { id: sale.unitId, name: sale.unitName },
          ...view,
        }));
      return parse(C.FiscalAdvanceTaxSalePageSchema, page(rows, q));
    },
  };
}
