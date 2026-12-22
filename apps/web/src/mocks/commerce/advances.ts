import * as C from "@sl/contracts";
import type { FinanceData } from "@/features/finance/data";
import { applicationsStore } from "@/mocks/applications/store";
import { recordSettlement } from "./settlements";
import {
  atomic,
  authorize,
  cents,
  day,
  fail,
  getCommerceStore,
  id,
  money,
  page,
  parse,
  unit,
  type StoredSale,
} from "./store";
import { plain, titleView } from "./titles";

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
): Pick<
  FinanceData,
  "customerAdvances" | "customerAdvanceSales" | "advanceCustomers" | "advanceStatement" | "offsetCredit"
> {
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

  /** O cliente da venda; o nome da pessoa, só a quem lê vendas naquela unidade (ADR-0064). */
  const customerOf = (sale: StoredSale): C.CustomerAdvanceCustomerRef => {
    if (sale.customerKind === "company")
      return {
        kind: "company",
        id: sale.company!.companyId,
        name: sale.company!.tradeName ?? sale.company!.corporateName,
      };
    const named =
      s.networkPermissions.includes("sales.read") ||
      (sale.unitId === s.activeUnitId && s.permissions.includes("sales.read"));
    return { kind: "person", id: sale.payer!.personId, name: named ? sale.payer!.name : null };
  };
  const byConfirmation = (a: StoredSale, b: StoredSale) =>
    a.confirmed!.at.localeCompare(b.confirmed!.at) || a.id.localeCompare(b.id);

  return {
    async advanceCustomers(input) {
      await authorize(s, "finance.read");
      const q = parse(C.CustomerAdvanceCustomerSearchSchema, input);
      const groups = new Map<string, { sale: StoredSale; p: ReturnType<typeof position> }[]>();
      for (const sale of visibleSales(q.unitId ?? undefined).sort(byConfirmation)) {
        const p = position(sale, "0000-01-01", day(s, sale.unitId));
        if (q.situation === "receivable" ? p.net >= 0n : p.net <= 0n) continue;
        if (q.situation === "expired" && !expired(sale)) continue;
        const key = customerOf(sale).id;
        groups.set(key, [...(groups.get(key) ?? []), { sale, p }]);
      }
      const total = (rows: { p: ReturnType<typeof position> }[], key: "received" | "returned" | "recognized") =>
        money(rows.reduce((a, r) => a + r.p.sum[key], 0n));
      const text = plain(q.search);
      const rows = [...groups.values()]
        .map((list) => {
          const open = list.flatMap(({ sale }) => openDoses(sale));
          const customer = list.map(({ sale }) => customerOf(sale)).find((c) => c.name) ?? customerOf(list[0]!.sale);
          const net = list.reduce((a, r) => a + r.p.net, 0n);
          return {
            id: customer.id,
            numbers: list.map(({ sale }) => String(sale.number)),
            customer,
            sale: { id: list[0]!.sale.id, number: list[0]!.sale.number! },
            sales: list.length,
            units: [
              ...new Map(list.map(({ sale }) => [sale.unitId, { id: sale.unitId, name: sale.unitName }])).values(),
            ],
            received: total(list, "received"),
            returned: total(list, "returned"),
            recognized: total(list, "recognized"),
            balance: money(net < 0n ? -net : net),
            openDoses: open.length,
            usableUntil:
              open
                .flatMap((d) => (d.package?.usableUntil ? [d.package.usableUntil] : []))
                .sort()
                .at(0) ?? null,
            expired: list.some(({ sale }) => expired(sale)),
          };
        })
        .filter((r) => !text || r.numbers.includes(text) || plain(r.customer.name ?? "").includes(text))
        .sort((a, b) => Number(cents(b.balance) - cents(a.balance)) || b.id.localeCompare(a.id));
      return parse(C.CustomerAdvanceCustomerPageSchema, page(rows, q));
    },
    async advanceStatement(ref, input) {
      await authorize(s, "finance.read");
      const q = parse(C.CustomerAdvanceStatementQuerySchema, input);
      const sales = visibleSales(q.unitId)
        .filter((sale) => sale.customerKind === ref.kind && customerOf(sale).id === ref.id)
        .sort(byConfirmation);
      const rank = (e: AdvanceEvent) => (e.received !== 0n ? 0 : e.recognized !== 0n ? 2 : 1);
      const events = sales
        .flatMap((sale) => advanceEvents(s, sale).map((e) => ({ sale, e })))
        .sort((a, b) => a.e.on.localeCompare(b.e.on) || rank(a.e) - rank(b.e));
      if (!events.length) fail("resource.not_found");
      const bySale = new Map<string, bigint>();
      const sum = { received: 0n, returned: 0n, recognized: 0n };
      let running = 0n;
      const refOf = (sale: StoredSale) => ({ id: sale.id, number: sale.number! });
      const entries = events.map(({ sale, e }, i) => {
        const amount = e.received - e.returned - e.recognized;
        for (const key of ["received", "returned", "recognized"] as const) sum[key] += e[key];
        running += amount;
        bySale.set(sale.id, (bySale.get(sale.id) ?? 0n) + amount);
        const event: C.CustomerAdvanceEvent =
          e.received !== 0n ? "payment" : e.returned !== 0n ? "refund" : e.recognized < 0n ? "use_undone" : "use";
        return {
          id: `${event}:${i}`,
          event,
          occurredOn: e.on,
          sale: refOf(sale),
          unit: { id: sale.unitId, name: sale.unitName },
          amount: money(amount),
          balanceAfter: money(running),
        };
      });
      const left = new Map(bySale);
      const upcoming = sales
        .flatMap((sale) => openDoses(sale).map((dose) => ({ sale, value: doseCents(sale, dose) })))
        .map(({ sale, value }) => {
          const before = left.get(sale.id) ?? 0n;
          left.set(sale.id, before - value);
          return {
            sale: refOf(sale),
            amount: money(value),
            balanceBefore: money(before),
            balanceAfter: money(before - value),
          };
        });
      const balances = [...bySale.values()];
      return parse(C.CustomerAdvanceStatementSchema, {
        customer: sales.map(customerOf).find((c) => c.name) ?? customerOf(sales[0]!),
        received: money(sum.received),
        returned: money(sum.returned),
        recognized: money(sum.recognized),
        available: money(balances.reduce((a, b) => a + max0(b), 0n)),
        receivable: money(balances.reduce((a, b) => a + max0(-b), 0n)),
        balance: money(running),
        entries,
        upcoming,
      });
    },
    async offsetCredit(input) {
      await authorize(s, "finance.write");
      const v = parse(C.CustomerCreditOffsetRequestSchema, input);
      const db = getCommerceStore(s);
      return atomic(db, () => {
        const view = (key: string, origin: C.FinanceTitleOrigin, path: string, message: string) => {
          const t = db.titles.find((r) => r.id === key && r.origin === origin);
          return t ? titleView(db, s, t) : fail("validation_failed", path, message);
        };
        const credit = view(v.creditTitleId, "sale_credit", "creditTitleId", "Selecione um crédito de empresa");
        const invoice = view(v.invoiceTitleId, "sale_invoice", "invoiceTitleId", "Selecione uma fatura");
        if (credit.counterparty.id !== invoice.counterparty.id)
          fail("validation_failed", "invoiceTitleId", "A fatura é de outra empresa");
        if (credit.legalEntityId !== invoice.legalEntityId)
          fail("validation_failed", "invoiceTitleId", "A fatura é de outro CNPJ da rede");
        const most = cents(credit.openAmount) < cents(invoice.openAmount) ? credit.openAmount : invoice.openAmount;
        if (cents(v.amount) > cents(most))
          fail("finance.settlement_exceeds_open", "amount", `O máximo é R$ ${most.replace(".", ",")}`);
        let transit = db.accounts.find((a) => a.kind === "transit" && a.legalEntityId === credit.legalEntityId);
        if (!transit) {
          transit = {
            ...db.accounts.find((a) => a.kind === "bank")!,
            id: id(),
            kind: "transit",
            name: "Em trânsito",
            legalEntityId: credit.legalEntityId,
            unitId: null,
            unitName: null,
            balance: "0.00",
          };
          db.accounts.push(transit);
        }
        const settle = (titleId: string, batchId: string) =>
          recordSettlement(
            s,
            {
              accountId: transit.id,
              settledOn: day(s, invoice.unitId),
              reference: "Encontro de contas",
              lines: [{ titleId, principal: v.amount }],
            },
            { kind: "credit_offset", batchId },
          );
        const received = settle(invoice.id, id());
        const paid = settle(credit.id, received.id);
        db.batches.find((b) => b.id === received.id)!.link = { kind: "credit_offset", batchId: paid.id };
        db.audit.push({ action: "finance.credit_offset_recorded", refId: received.id, actor: paid.recorded });
        return parse(C.CustomerCreditOffsetSchema, {
          batchId: received.id,
          credit: view(credit.id, "sale_credit", "creditTitleId", ""),
          invoice: view(invoice.id, "sale_invoice", "invoiceTitleId", ""),
          amount: money(cents(v.amount)),
        });
      });
    },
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
