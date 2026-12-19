import * as C from "@sl/contracts";
import type { FinanceData } from "@/features/finance/data";
import { applicationsStore } from "@/mocks/applications/store";
import { authorize, cents, day, fail, getCommerceStore, money, page, parse, unit, type StoredSale } from "./store";

/*
 * Adiantamento de clientes (ADR-0055) na API fictícia: o dinheiro recebido vira receita quando a dose é aplicada.
 *
 * Simplificações (a API real tem um livro próprio): o recebido da venda a empresa entra no dia da confirmação, e o
 * serviço cancelado sai da receita desde o dia em que ela nasceu.
 */

export interface AdvanceEvent {
  /** `AAAA-MM-DD`, no fuso da unidade da venda. */
  on: string;
  received: bigint;
  returned: bigint;
  recognized: bigint;
  /** O dia em que a receita nasceu (o estorno da dose volta com o imposto daquele dia). */
  taxOn: string;
}
/** O valor de uma dose: a parte dela no pacote ou o preço do item. */
export function doseCents(sale: StoredSale, dose: C.DoseEntitlement): bigint {
  if (dose.package) return cents(dose.package.allocatedAmount);
  const item = sale.items.find((i) => i.id === dose.saleItemId)!;
  const left = item.quantity - item.cancelledQuantity;
  return left > 0 ? cents(item.total) / BigInt(left) : 0n;
}
export const currentApplication = (entitlementId: string) =>
  applicationsStore.applications.find((a) => a.entitlementId === entitlementId && !a.reversed) ?? null;

/** Os fatos de uma venda: o que foi pago, o que foi devolvido e o que virou receita, dia a dia. */
export function advanceEvents(s: C.SessionContext, sale: StoredSale): AdvanceEvent[] {
  if (!sale.confirmed) return [];
  const on = (at: string) => day(s, sale.unitId, at);
  const confirmed = on(sale.confirmed.at);
  const event = (date: string, values: Partial<AdvanceEvent>): AdvanceEvent => ({
    on: date,
    received: 0n,
    returned: 0n,
    recognized: 0n,
    taxOn: date,
    ...values,
  });
  const doses = getCommerceStore(s).entitlements.filter((d) => d.saleId === sale.id);
  return [
    ...(sale.customerKind === "company"
      ? [event(confirmed, { received: cents(sale.paidTotal) })]
      : sale.payments.filter((p) => !p.corrected).map((p) => event(on(p.received.at), { received: cents(p.amount) }))),
    ...sale.refunds.map((r) => event(on(r.created.at), { returned: cents(r.amount) })),
    ...sale.items
      .filter((i) => i.itemKind === "service" && sale.status === "confirmed")
      .map((i) => event(confirmed, { recognized: cents(i.total) })),
    ...doses.flatMap((dose) =>
      applicationsStore.applications
        .filter((a) => a.entitlementId === dose.id)
        .flatMap((a) => {
          const value = doseCents(sale, dose);
          const applied = on(a.applied.at);
          return [
            event(applied, { recognized: value }),
            ...(a.reversed ? [event(on(a.reversed.at), { recognized: -value, taxOn: applied })] : []),
          ];
        }),
    ),
  ].filter((e) => e.received !== 0n || e.returned !== 0n || e.recognized !== 0n);
}
/** O primeiro e o último dia do mês; no mês corrente, até hoje. Mês que não começou é recusado. */
export function advancePeriod(s: C.SessionContext, month: string) {
  const today = day(s);
  if (month > today.slice(0, 7)) fail("validation_failed", "month", "Este mês ainda não começou.");
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
  return { from: `${month}-01`, until: last < today ? last : today };
}
const max0 = (value: bigint) => (value > 0n ? value : 0n);

export function createAdvancesMock(
  s: C.SessionContext,
): Pick<FinanceData, "customerAdvances" | "customerAdvanceSales"> {
  const visibleSales = (unitId?: string) => {
    if (unitId) unit(s, unitId, "finance.read");
    return getCommerceStore(s).sales.filter(
      (sale) =>
        sale.confirmed &&
        (unitId
          ? sale.unitId === unitId
          : s.networkPermissions.includes("finance.read") || sale.unitId === s.activeUnitId),
    );
  };
  function position(sale: StoredSale, from: string, until: string) {
    const sum = { received: 0n, returned: 0n, recognized: 0n };
    const inMonth = { received: 0n, returned: 0n, recognized: 0n };
    let before = 0n;
    for (const e of advanceEvents(s, sale)) {
      if (e.on > until) continue;
      if (e.on < from) before += e.received - e.returned - e.recognized;
      for (const key of ["received", "returned", "recognized"] as const) {
        sum[key] += e[key];
        if (e.on >= from) inMonth[key] += e[key];
      }
    }
    return { before, net: sum.received - sum.returned - sum.recognized, sum, inMonth };
  }
  const openDoses = (sale: StoredSale) =>
    getCommerceStore(s).entitlements.filter(
      (d) => d.saleId === sale.id && !["applied", "cancelled"].includes(d.status) && !currentApplication(d.id),
    );
  const expired = (sale: StoredSale) =>
    openDoses(sale).some((d) => d.package?.usableUntil && d.package.usableUntil < day(s, sale.unitId));

  return {
    async customerAdvances(input) {
      await authorize(s, "finance.read");
      const q = parse(C.CustomerAdvanceQuerySchema, input);
      const { from, until } = advancePeriod(s, q.month);
      const empty = () => ({
        opening: 0n,
        received: 0n,
        returned: 0n,
        recognized: 0n,
        closing: 0n,
        receivable: 0n,
        due: 0n,
      });
      const units = new Map<string, ReturnType<typeof empty>>();
      const late = { sales: 0, amount: 0n };
      for (const sale of visibleSales(q.unitId)) {
        const p = position(sale, from, until);
        const row = units.get(sale.unitId) ?? empty();
        units.set(sale.unitId, row);
        row.opening += max0(p.before);
        row.due += max0(-p.before);
        row.received += p.inMonth.received;
        row.returned += p.inMonth.returned;
        row.recognized += p.inMonth.recognized;
        row.closing += max0(p.net);
        row.receivable += max0(-p.net);
        if (p.net > 0n && expired(sale)) {
          late.sales += 1;
          late.amount += p.net;
        }
      }
      const total = empty();
      for (const row of units.values())
        for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += row[key];
      const view = (r: ReturnType<typeof empty>): C.CustomerAdvanceMovement => ({
        opening: money(r.opening),
        received: money(r.received),
        returned: money(r.returned),
        recognized: money(r.recognized),
        receivableChange: money(r.receivable - r.due),
        closing: money(r.closing),
        receivable: money(r.receivable),
      });
      return parse(C.CustomerAdvanceSummarySchema, {
        month: q.month,
        until,
        total: view(total),
        units: [...units].map(([id, row]) => {
          const u = s.units.find((v) => v.id === id)!;
          return {
            unit: { id, name: u.name },
            legalEntity: { id: u.legalEntityId, cnpj: u.legalEntityCnpj, name: u.legalEntityName },
            ...view(row),
          };
        }),
        expired: { sales: late.sales, amount: money(late.amount) },
      });
    },
    async customerAdvanceSales(input) {
      await authorize(s, "finance.read");
      const q = parse(C.CustomerAdvanceSaleQuerySchema, input);
      const { from, until } = advancePeriod(s, q.month);
      const rows = visibleSales(q.unitId)
        .map((sale) => ({ sale, p: position(sale, from, until) }))
        .filter(({ sale, p }) =>
          q.situation === "receivable" ? p.net < 0n : p.net > 0n && (q.situation === "advance" || expired(sale)),
        )
        .sort((a, b) => a.sale.confirmed!.at.localeCompare(b.sale.confirmed!.at) || a.sale.id.localeCompare(b.sale.id))
        .map(({ sale, p }) => {
          const open = openDoses(sale);
          return {
            id: sale.id,
            sale: { id: sale.id, number: sale.number! },
            unit: { id: sale.unitId, name: sale.unitName },
            customerKind: sale.customerKind,
            confirmedOn: day(s, sale.unitId, sale.confirmed!.at),
            received: money(p.sum.received),
            returned: money(p.sum.returned),
            recognized: money(p.sum.recognized),
            balance: money(p.net < 0n ? -p.net : p.net),
            openDoses: open.length,
            usableUntil:
              open
                .flatMap((d) => (d.package?.usableUntil ? [d.package.usableUntil] : []))
                .sort()
                .at(0) ?? null,
            expired: expired(sale),
          };
        });
      return parse(C.CustomerAdvanceSalePageSchema, page(rows, q));
    },
  };
}
