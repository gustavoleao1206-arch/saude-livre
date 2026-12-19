import { mockLotCosts } from "./stock-lot-cost";
// API fictícia da CENTRAL DO ESTOQUE (ADR-0045, etapa 1; 0.50.0), em memória, com as mesmas regras da API real
// (`apps/api/src/modules/stock/stock-center.service.ts`): cada dose física numa só situação (`splitDoses`), nível pelo
// contrato (`stockLevelOf`), faixas de validade sem sobreposição, risco de vencer pelo FEFO (`expiryRiskOf`), custo do
// lote pela média ponderada dos recebimentos não estornados e preço vigente (o da unidade antes do da rede).
// Diferenças assumidas: o custo do saldo inicial não é lido (os lotes DEMO ficam "sem custo") e não há transferências
// nesta API fictícia (em trânsito e pedidas ficam em zero).
import * as C from "@sl/contracts";
import { getCommerceStore } from "@/mocks/commerce/store";
import { balances, hasAt, type StockState } from "./stock-state";
import { authorize, fail, now, parse, today, type SuppliesStore } from "./store";

const DAY = 86_400_000;
const OPEN_ORDER_STATUSES: readonly string[] = ["approved", "sent", "partially_received"];
const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const valueCents = (doses: number, ticks: bigint) => (BigInt(doses) * ticks + 50n) / 100n;
const money = (cents: bigint) => C.centsToMoney(cents < 0n ? 0n : cents);
const signedMoney = (cents: bigint) => (cents < 0n ? `-${C.centsToMoney(-cents)}` : C.centsToMoney(cents));
const oneDecimal = (value: number) => Math.round(value * 10) / 10;
const pct = (part: bigint, whole: bigint) => (whole > 0n ? oneDecimal(Number((part * 10_000n) / whole) / 100) : null);

/** Mesma distribuição dos centavos por unidade e vacina da API. */
export function mockPendingCostShares() {
  const totals = new Map<string, bigint>();
  return (group: string, ticks: bigint) => {
    const before = totals.get(group) ?? 0n;
    const after = before + ticks;
    totals.set(group, after);
    return (after + 50n) / 100n - (before + 50n) / 100n;
  };
}

interface Acc {
  unitId: string | null;
  unitName: string;
  vaccineId: string;
  vaccineName: string;
  manufacturers: Set<string>;
  suppliers: Map<string, string>;
  physical: number;
  available: number;
  reserved: number;
  quarantine: number;
  expired: number;
  /** (0.57.0) Doses com cadastro pendente (no físico, fora do disponível). */
  pendingRegistration: number;
  onOrder: number;
  minimum: number | null;
  ideal: number | null;
  maximum: number | null;
  outflow: number;
  lossDoses: number;
  deltaSince: number;
  nextExpiry: C.StockCenterRow["nextExpiry"];
  lastOutflowAt: string | null;
  lastEntryAt: string | null;
  costCents: bigint;
  knownCostDoses: number;
  unknownCostDoses: number;
  usableKnownCostCents: bigint;
  quarantineCostCents: bigint;
  pendingCostCents: bigint;
  expiredCostCents: bigint;
  reservedCostCents: bigint;
  expiringCostCents: bigint;
  lossCostCents: bigint;
  priceCents: bigint | null;
  priceMixed: boolean;
  merged: number;
  saleCents: bigint;
  lastCostTicks: bigint | null;
}
const newAcc = (unitId: string | null, unitName: string, vaccineId: string, vaccineName: string): Acc => ({
  unitId,
  unitName,
  vaccineId,
  vaccineName,
  manufacturers: new Set(),
  suppliers: new Map(),
  physical: 0,
  available: 0,
  reserved: 0,
  quarantine: 0,
  expired: 0,
  pendingRegistration: 0,
  onOrder: 0,
  minimum: null,
  ideal: null,
  maximum: null,
  outflow: 0,
  lossDoses: 0,
  deltaSince: 0,
  nextExpiry: null,
  lastOutflowAt: null,
  lastEntryAt: null,
  costCents: 0n,
  knownCostDoses: 0,
  unknownCostDoses: 0,
  usableKnownCostCents: 0n,
  quarantineCostCents: 0n,
  pendingCostCents: 0n,
  expiredCostCents: 0n,
  reservedCostCents: 0n,
  expiringCostCents: 0n,
  lossCostCents: 0n,
  priceCents: null,
  priceMixed: false,
  merged: 0,
  saleCents: 0n,
  lastCostTicks: null,
});
const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);

export function createStockCenterMock(
  session: C.SessionContext,
  db: StockState,
  supplies: SuppliesStore,
): Pick<import("@/features/stock/data").StockData, "center" | "centerLots"> {
  function scope(unitId: string | undefined, periodDays: C.StockCenterPeriod) {
    let units: C.SessionContext["units"];
    if (unitId) {
      if (!hasAt(session, unitId, "stock.read")) fail("validation_failed", "unitId");
      units = session.units.filter((u) => u.id === unitId);
    } else {
      units = session.units
        .filter((u) => hasAt(session, u.id, "stock.read"))
        .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
      if (units.length === 0) fail("access.forbidden");
    }
    const days = Number(periodDays);
    const at = now();
    const since = new Date(Date.parse(at) - days * DAY).toISOString();
    return {
      units,
      financial: units.every((u) => hasAt(session, u.id, "stock.costs.read")),
      days,
      at,
      since,
      today: today(session, units[0]!.id),
      from: addDays(today(session, units[0]!.id), -days),
    };
  }
  type Scope = ReturnType<typeof scope>;

  function lotBalances(sc: Scope) {
    return sc.units.flatMap((u) =>
      balances(db, session, u.id)
        .filter((b) => b.onHand > 0)
        .map((b) => ({
          ...b,
          ...C.splitDoses({ onHand: b.onHand, reserved: b.reserved, blocked: b.blocked, expired: b.expired }),
        })),
    );
  }
  /** Custo por dose de cada lote (décimos de milésimo): média ponderada dos recebimentos não estornados. */
  const lotCosts = () => mockLotCosts(db);
  /** O recebimento mais recente (não estornado) de cada lote. */
  function lotOrigins() {
    const out = new Map<string, C.StockReceipt>();
    for (const r of db.receipts.filter((r) => !r.reversed))
      for (const item of r.items)
        for (const l of item.lots) {
          const current = out.get(l.lot.id);
          if (!current || current.received.at < r.received.at) out.set(l.lot.id, r);
        }
    return out;
  }
  function lastCosts() {
    const out = new Map<string, { at: string; ticks: bigint }>();
    for (const r of db.receipts.filter((r) => !r.reversed))
      for (const item of r.items.filter((i) => !i.isBonus)) {
        const vaccineId = item.lots[0]?.lot.product.vaccineId;
        if (!vaccineId) continue;
        const current = out.get(vaccineId);
        if (!current || current.at < r.received.at)
          out.set(vaccineId, { at: r.received.at, ticks: C.unitPriceToTicks(item.unitCostPerDose) });
      }
    return out;
  }
  function priceOf(unitId: string, vaccineId: string): bigint | null {
    const rows = getCommerceStore(session)
      .prices.filter((p) => !p.cancelled && p.itemKind === "vaccine" && p.itemId === vaccineId && p.validFrom <= now())
      .sort((a, b) => b.validFrom.localeCompare(a.validFrom));
    const p = rows.find((r) => r.unitId === unitId) ?? rows.find((r) => r.unitId === null);
    return p ? C.moneyToCents(p.price) : null;
  }
  const lotOf = (id: string) => db.lots.find((l) => l.id === id);

  function finish(acc: Acc, sc: Scope): C.StockCenterRow {
    const daily = acc.outflow > 0 ? acc.outflow / sc.days : 0;
    const flags: C.StockFlag[] = [];
    if (acc.nextExpiry && acc.nextExpiry.daysToExpiry <= C.STOCK_CENTER_RULES.expiringDays) flags.push("expiring");
    if (acc.expired > 0) flags.push("expired");
    if (acc.quarantine > 0) flags.push("quarantine");
    if (acc.physical - acc.pendingRegistration > 0 && acc.outflow <= 0) flags.push("no_movement");
    if (acc.pendingRegistration > 0) flags.push("registration_pending");
    const averageTicks =
      acc.knownCostDoses > 0
        ? (acc.costCents * 100n + BigInt(acc.knownCostDoses) / 2n) / BigInt(acc.knownCostDoses)
        : null;
    const price = acc.priceMixed ? null : acc.priceCents;
    return {
      unitId: acc.unitId,
      unitName: acc.unitName,
      vaccineId: acc.vaccineId,
      vaccineName: acc.vaccineName,
      manufacturers: [...acc.manufacturers].sort((a, b) => a.localeCompare(b, "pt-BR")),
      suppliers: [...acc.suppliers]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
      physical: acc.physical,
      available: acc.available,
      reserved: acc.reserved,
      quarantine: acc.quarantine,
      expired: acc.expired,
      pendingRegistration: acc.pendingRegistration,
      inTransit: 0,
      transferRequested: 0,
      onOrder: acc.onOrder,
      minimum: acc.minimum,
      ideal: acc.ideal,
      maximum: acc.maximum,
      outflowDoses: acc.outflow,
      monthlyOutflow: oneDecimal(acc.outflow > 0 ? (acc.outflow / sc.days) * 30 : 0),
      coverageDays: C.coverageDaysOf(acc.available, daily),
      ruptureOn: acc.outflow > 0 ? addDays(sc.today, Math.floor((acc.available * sc.days) / acc.outflow)) : null,
      nextExpiry: acc.nextExpiry,
      lastOutflowAt: acc.lastOutflowAt,
      lastEntryAt: acc.lastEntryAt,
      level: C.stockLevelOf({
        available: acc.available,
        minimum: acc.minimum,
        maximum: acc.maximum,
        dailyOutflow: daily,
      }),
      flags,
      money: sc.financial
        ? {
            averageCost: averageTicks !== null ? C.ticksToUnitPrice(averageTicks) : null,
            lastCost: acc.lastCostTicks !== null ? C.ticksToUnitPrice(acc.lastCostTicks) : null,
            salePrice: price !== null ? C.centsToMoney(price) : null,
            grossMarginPct:
              price !== null && price > 0n && averageTicks !== null
                ? oneDecimal(Number(((price * 100n - averageTicks) * 10_000n) / (price * 100n)) / 100)
                : null,
            costValue: money(acc.costCents),
            saleValue: acc.priceCents !== null ? money(acc.saleCents) : null,
            unknownCostDoses: acc.unknownCostDoses,
          }
        : null,
    };
  }

  return {
    async center(input) {
      // O guarda da API: `stock.read` na unidade ativa (cabeçalho X-Unit-Id).
      await authorize(session, "stock.read");
      const q = parse(C.StockCenterQuerySchema, input);
      const sc = scope(q.unitId, q.periodDays);
      const unitIds = new Set(sc.units.map((u) => u.id));
      const unitName = new Map(sc.units.map((u) => [u.id, u.name]));
      const all = lotBalances(sc);
      const costs = sc.financial ? lotCosts() : new Map<string, bigint>();
      const origins = lotOrigins();
      const rows = new Map<string, Acc>();
      const accOf = (unitId: string, vaccineId: string, vaccineName: string) => {
        const key = `${unitId}:${vaccineId}`;
        let acc = rows.get(key);
        if (!acc) rows.set(key, (acc = newAcc(unitId, unitName.get(unitId) ?? "", vaccineId, vaccineName)));
        return acc;
      };
      const bands = new Map(C.STOCK_EXPIRY_BANDS.map((b) => [b, { doses: 0, lots: 0, cost: 0n, sale: 0n }]));
      let unpricedDoses = 0,
        grossProfitCents = 0n,
        grossSaleCents = 0n;
      for (const b of all) {
        const acc = accOf(b.unitId, b.lot.product.vaccineId, b.lot.product.vaccineName);
        acc.manufacturers.add(b.lot.product.manufacturer);
        const origin = origins.get(b.lot.id);
        if (origin) acc.suppliers.set(origin.supplier.id, origin.supplier.name);
        acc.physical += b.onHand;
        acc.available += b.available;
        acc.reserved += b.reserved;
        acc.quarantine += b.quarantine;
        acc.expired += b.expired;
        const usable = b.available + b.reserved;
        if (b.daysToExpiry >= 0 && (!acc.nextExpiry || b.daysToExpiry < acc.nextExpiry.daysToExpiry))
          acc.nextExpiry = {
            lotId: b.lot.id,
            lotNumber: b.lot.lotNumber,
            expiresOn: b.lot.expiresOn,
            daysToExpiry: b.daysToExpiry,
            doses: b.onHand,
          };
        const band = bands.get(C.expiryBandOf(b.daysToExpiry))!;
        band.doses += b.onHand;
        band.lots += 1;
        if (!sc.financial) continue;
        const priceCents = priceOf(b.unitId, b.lot.product.vaccineId);
        if (priceCents === null) unpricedDoses += usable;
        else {
          band.sale += BigInt(usable) * priceCents;
          acc.saleCents += BigInt(usable) * priceCents;
        }
        const ticks = costs.get(b.lot.id);
        if (ticks === undefined) {
          acc.unknownCostDoses += b.onHand;
          continue;
        }
        const cost = valueCents(b.onHand, ticks);
        acc.costCents += cost;
        acc.knownCostDoses += b.onHand;
        acc.quarantineCostCents += valueCents(b.quarantine, ticks);
        acc.expiredCostCents += valueCents(b.expired, ticks);
        acc.reservedCostCents += valueCents(b.reserved, ticks);
        if (b.daysToExpiry >= 0 && b.daysToExpiry <= C.STOCK_CENTER_RULES.expiringDays) acc.expiringCostCents += cost;
        band.cost += cost;
        acc.usableKnownCostCents += valueCents(usable, ticks);
        if (priceCents !== null && usable > 0) {
          grossSaleCents += BigInt(usable) * priceCents;
          grossProfitCents += BigInt(usable) * priceCents - valueCents(usable, ticks);
        }
      }
      // (0.57.0, como a API) O cadastro pendente: no físico e no valor, numa coluna própria (não é lote: fora do
      // disponível e das faixas de validade).
      const pending = db.pendingItems
        .filter((i) => unitIds.has(i.unitId) && i.dosesRemaining > 0)
        .sort((a, b) => a.id.localeCompare(b.id));
      const share = mockPendingCostShares();
      const pendingCosts = new Map<string, string>();
      for (const i of pending) {
        const acc = accOf(i.unitId, i.vaccineId, i.vaccineName);
        acc.physical += i.dosesRemaining;
        acc.pendingRegistration += i.dosesRemaining;
        if (!sc.financial) continue;
        if (i.unitCostPerDose === null) {
          acc.unknownCostDoses += i.dosesRemaining;
          continue;
        }
        const cost = share(
          `${i.unitId}:${i.vaccineId}`,
          BigInt(i.dosesRemaining) * C.unitPriceToTicks(i.unitCostPerDose),
        );
        pendingCosts.set(i.id, money(cost));
        acc.knownCostDoses += i.dosesRemaining;
        acc.costCents += cost;
        acc.pendingCostCents += cost;
      }
      for (const m of db.pendingMovements) {
        const i = db.pendingItems.find((i) => i.id === m.itemId);
        if (!i || !unitIds.has(i.unitId) || m.recorded.at < sc.since) continue;
        accOf(i.unitId, i.vaccineId, i.vaccineName).deltaSince += m.dosesDelta;
      }
      for (const u of sc.units)
        for (const m of db.minimums[u.id] ?? []) {
          if (m.minDoses === null && m.idealDoses === null && m.maxDoses === null) continue;
          const acc = accOf(u.id, m.vaccineId, m.vaccineName);
          acc.minimum = m.minDoses;
          acc.ideal = m.idealDoses ?? null;
          acc.maximum = m.maxDoses ?? null;
        }
      for (const m of db.movements.filter((m) => unitIds.has(m.unitId))) {
        const l = lotOf(m.lot.id) ?? m.lot;
        const acc = accOf(m.unitId, l.product.vaccineId, l.product.vaccineName);
        if (m.kind === "consume") acc.lastOutflowAt = later(acc.lastOutflowAt, m.recorded.at);
        if (["entry", "opening", "transfer_in"].includes(m.kind))
          acc.lastEntryAt = later(acc.lastEntryAt, m.recorded.at);
        if (m.recorded.at < sc.since) continue;
        acc.deltaSince += m.onHandDelta;
        if (m.kind === "consume" || m.kind === "application_reversal") acc.outflow -= m.onHandDelta;
        if (m.kind === "loss") {
          acc.lossDoses -= m.onHandDelta;
          const ticks = costs.get(l.id);
          if (ticks !== undefined) acc.lossCostCents += valueCents(-m.onHandDelta, ticks);
        }
      }
      let pendingPurchaseOrders = 0,
        pendingPurchaseDoses = 0;
      for (const o of supplies.orders.filter((o) => unitIds.has(o.unitId) && OPEN_ORDER_STATUSES.includes(o.status))) {
        let open = 0;
        for (const item of o.items) {
          const missing = Math.max(0, item.doses - item.receivedDoses);
          const product = supplies.products.find((p) => p.id === item.productId);
          if (!missing || !product) continue;
          open += missing;
          accOf(o.unitId, product.vaccineId, product.vaccineName).onOrder += missing;
        }
        if (open > 0) {
          pendingPurchaseOrders += 1;
          pendingPurchaseDoses += open;
        }
      }
      if (sc.financial) {
        const last = lastCosts();
        for (const acc of rows.values()) {
          acc.priceCents = priceOf(acc.unitId!, acc.vaccineId);
          acc.lastCostTicks = last.get(acc.vaccineId)?.ticks ?? null;
        }
      }
      const unitRows = [...rows.values()].sort(
        (a, b) => a.vaccineName.localeCompare(b.vaccineName, "pt-BR") || a.unitName.localeCompare(b.unitName, "pt-BR"),
      );
      const finished = unitRows.map((acc) => finish(acc, sc));
      let vaccines: C.StockCenterRow[] = [];
      if (sc.units.length > 1) {
        const byVaccine = new Map<string, Acc>();
        for (const acc of unitRows) {
          const v = byVaccine.get(acc.vaccineId) ?? newAcc(null, "Todas as unidades", acc.vaccineId, acc.vaccineName);
          for (const m of acc.manufacturers) v.manufacturers.add(m);
          for (const [id, name] of acc.suppliers) v.suppliers.set(id, name);
          const add = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);
          v.minimum = add(v.minimum, acc.minimum);
          v.ideal = add(v.ideal, acc.ideal);
          v.maximum = add(v.maximum, acc.maximum);
          for (const key of [
            "physical",
            "available",
            "reserved",
            "quarantine",
            "expired",
            "pendingRegistration",
            "onOrder",
            "outflow",
            "lossDoses",
            "deltaSince",
            "knownCostDoses",
            "unknownCostDoses",
          ] as const)
            v[key] += acc[key];
          for (const key of [
            "costCents",
            "usableKnownCostCents",
            "quarantineCostCents",
            "pendingCostCents",
            "expiredCostCents",
            "reservedCostCents",
            "expiringCostCents",
            "lossCostCents",
            "saleCents",
          ] as const)
            v[key] += acc[key];
          if (acc.nextExpiry && (!v.nextExpiry || acc.nextExpiry.daysToExpiry < v.nextExpiry.daysToExpiry))
            v.nextExpiry = acc.nextExpiry;
          v.lastOutflowAt = later(v.lastOutflowAt, acc.lastOutflowAt);
          v.lastEntryAt = later(v.lastEntryAt, acc.lastEntryAt);
          if (v.merged === 0) v.priceCents = acc.priceCents;
          else if (v.priceCents !== acc.priceCents) v.priceMixed = true;
          v.merged += 1;
          v.lastCostTicks = v.lastCostTicks ?? acc.lastCostTicks;
          byVaccine.set(acc.vaccineId, v);
        }
        vaccines = [...byVaccine.values()].map((acc) => finish(acc, sc));
      }

      const sum = (pick: (r: Acc) => number) => unitRows.reduce((s, r) => s + pick(r), 0);
      const sumBig = (pick: (r: Acc) => bigint) => unitRows.reduce((s, r) => s + pick(r), 0n);
      const levelCount = (level: C.StockLevel) => finished.filter((r) => r.level === level).length;
      const outflowTotal = sum((r) => r.outflow);
      const lossTotal = sum((r) => r.lossDoses);
      const availableTotal = sum((r) => r.available);
      const physicalTotal = sum((r) => r.physical);
      const averagePhysical = (physicalTotal - sum((r) => r.deltaSince) + physicalTotal) / 2;
      const ruptureLimit = addDays(sc.today, C.STOCK_CENTER_RULES.ruptureSoonDays);
      const ranked = new Map<string, { vaccineId: string; vaccineName: string; doses: number; physical: number }>();
      for (const r of unitRows) {
        const v = ranked.get(r.vaccineId) ?? {
          vaccineId: r.vaccineId,
          vaccineName: r.vaccineName,
          doses: 0,
          physical: 0,
        };
        v.doses += r.outflow;
        v.physical += r.physical;
        ranked.set(r.vaccineId, v);
      }
      const pick = ({ vaccineId, vaccineName, doses }: { vaccineId: string; vaccineName: string; doses: number }) => ({
        vaccineId,
        vaccineName,
        doses,
      });
      return C.StockCenterSchema.parse({
        ...(q.detail === "workspace"
          ? {
              workspace: {
                units: session.units.filter((u) => hasAt(session, u.id, "stock.read")),
                catalog: supplies.vaccines.filter((v) => v.status === "active"),
                products: supplies.products
                  .filter((p) => p.status === "active" || all.some((b) => b.lot.product.id === p.id))
                  .map((p) => ({
                    ...p,
                    codes: db.supplierCodes.filter((c) => c.productId === p.id).map((c) => c.code),
                  })),
                lots: all.map((b) => {
                  const ticks = costs.get(b.lot.id);
                  return {
                    ...b,
                    physical: b.onHand,
                    daysToExpiry: Math.round((Date.parse(b.lot.expiresOn) - Date.parse(sc.today)) / DAY),
                    money: sc.financial
                      ? {
                          unitCost: ticks === undefined ? null : C.ticksToUnitPrice(ticks),
                          costValue: ticks === undefined ? null : money(valueCents(b.onHand, ticks)),
                          unknownCostDoses: ticks === undefined ? b.onHand : 0,
                        }
                      : null,
                  };
                }),
                pending: pending.map((p) => ({
                  ...p,
                  doses: p.dosesRemaining,
                  daysToExpiry: p.expiresOn ? Math.round((Date.parse(p.expiresOn) - Date.parse(sc.today)) / DAY) : null,
                  money: sc.financial ? { costValue: pendingCosts.get(p.id) ?? null } : null,
                })),
              },
            }
          : {}),
        scope: {
          units: sc.units.map((u) => ({ id: u.id, name: u.name })),
          consolidated: sc.units.length > 1,
          periodDays: sc.days,
          from: sc.from,
          to: sc.today,
          financial: sc.financial,
          generatedAt: sc.at,
        },
        kpis: {
          quantity: {
            vaccines: supplies.vaccines.filter((v) => v.status === "active").length,
            physical: physicalTotal,
            available: availableTotal,
            reserved: sum((r) => r.reserved),
            quarantine: sum((r) => r.quarantine),
            inTransit: 0,
            expired: sum((r) => r.expired),
            pendingRegistration: sum((r) => r.pendingRegistration),
            expiringSoon: all
              .filter((b) => b.daysToExpiry >= 0 && b.daysToExpiry <= C.STOCK_CENTER_RULES.expiringDays)
              .reduce((s, b) => s + b.onHand, 0),
            out: levelCount("out"),
            critical: levelCount("critical"),
            low: levelCount("low"),
            excess: levelCount("excess"),
          },
          money: sc.financial
            ? {
                costValue: money(sumBig((r) => r.costCents)),
                saleValue: money([...bands.values()].reduce((s, b) => s + b.sale, 0n)),
                immobilizedValue: money(
                  sumBig((r) => r.quarantineCostCents + r.expiredCostCents + r.pendingCostCents) +
                    unitRows
                      .filter((r) => r.physical > 0 && r.outflow <= 0)
                      .reduce((s, r) => s + r.usableKnownCostCents, 0n),
                ),
                grossProfit: signedMoney(grossProfitCents),
                weightedMarginPct: pct(grossProfitCents, grossSaleCents),
                contributionMarginPct: null,
                reservedValue: money(sumBig((r) => r.reservedCostCents)),
                expiringValue: money(sumBig((r) => r.expiringCostCents)),
                quarantineValue: money(sumBig((r) => r.quarantineCostCents)),
                expiredValue: money(sumBig((r) => r.expiredCostCents)),
                lossValue: money(sumBig((r) => r.lossCostCents)),
                unknownCostDoses: sum((r) => r.unknownCostDoses),
                unpricedDoses,
              }
            : null,
          management: {
            turnover: averagePhysical > 0 ? oneDecimal(outflowTotal / averagePhysical) : null,
            coverageDays: C.coverageDaysOf(availableTotal, outflowTotal / sc.days),
            ruptureSoon: finished.filter(
              (r) => r.outflowDoses > 0 && (r.available === 0 || (r.ruptureOn !== null && r.ruptureOn <= ruptureLimit)),
            ).length,
            topOutflow: [...ranked.values()]
              .filter((v) => v.doses > 0)
              .sort((a, b) => b.doses - a.doses || a.vaccineName.localeCompare(b.vaccineName, "pt-BR"))
              .slice(0, 5)
              .map(pick),
            bottomOutflow: [...ranked.values()]
              .filter((v) => v.physical > 0)
              .sort((a, b) => a.doses - b.doses || a.vaccineName.localeCompare(b.vaccineName, "pt-BR"))
              .slice(0, 5)
              .map(pick),
            noMovement: finished.filter((r) => r.flags.includes("no_movement")).length,
            pendingPurchaseOrders,
            pendingPurchaseDoses,
            pendingTransfers: 0,
            lossDoses: lossTotal,
            lossIndexPct:
              outflowTotal + lossTotal > 0 ? oneDecimal((lossTotal / (outflowTotal + lossTotal)) * 100) : null,
          },
        },
        rows: finished,
        vaccines,
        expiryBands: C.STOCK_EXPIRY_BANDS.map((band) => {
          const b = bands.get(band)!;
          return {
            band,
            doses: b.doses,
            lots: b.lots,
            costValue: sc.financial ? money(b.cost) : null,
            saleValue: sc.financial ? money(b.sale) : null,
          };
        }),
        units: sc.units.map((u) => {
          const mine = unitRows.filter((r) => r.unitId === u.id);
          const s = (f: (r: Acc) => number) => mine.reduce((acc, r) => acc + f(r), 0);
          const physical = s((r) => r.physical);
          const avg = (physical - s((r) => r.deltaSince) + physical) / 2;
          return {
            unitId: u.id,
            unitName: u.name,
            physical,
            available: s((r) => r.available),
            reserved: s((r) => r.reserved),
            quarantine: s((r) => r.quarantine),
            expired: s((r) => r.expired),
            outflowDoses: s((r) => r.outflow),
            lossDoses: s((r) => r.lossDoses),
            turnover: avg > 0 ? oneDecimal(s((r) => r.outflow) / avg) : null,
            needsRestock: finished.filter((r) => r.unitId === u.id && ["out", "critical", "low"].includes(r.level))
              .length,
            costValue: sc.financial ? money(mine.reduce((acc, r) => acc + r.costCents, 0n)) : null,
            saleValue: sc.financial ? money(mine.reduce((acc, r) => acc + r.saleCents, 0n)) : null,
          };
        }),
      });
    },

    async centerLots(input) {
      await authorize(session, "stock.read");
      const q = parse(C.StockCenterLotsQuerySchema, input);
      const sc = scope(q.unitId, q.periodDays);
      const unitIds = new Set(sc.units.map((u) => u.id));
      const all = lotBalances(sc);
      const outflow = new Map<string, number>();
      for (const m of db.movements) {
        if (!unitIds.has(m.unitId) || m.recorded.at < sc.since) continue;
        if (m.kind !== "consume" && m.kind !== "application_reversal") continue;
        const key = `${m.unitId}:${m.lot.product.vaccineId}`;
        outflow.set(key, (outflow.get(key) ?? 0) - m.onHandDelta);
      }
      const risk = new Map<string, number>();
      const groups = new Map<string, typeof all>();
      for (const b of all) {
        const key = `${b.unitId}:${b.lot.product.vaccineId}`;
        groups.set(key, [...(groups.get(key) ?? []), b]);
      }
      for (const [key, lots] of groups) {
        const values = C.expiryRiskOf(
          lots.map((l) => ({ doses: l.available + l.reserved, daysToExpiry: l.daysToExpiry })),
          Math.max(0, outflow.get(key) ?? 0) / sc.days,
        );
        lots.forEach((l, i) => risk.set(`${l.unitId}:${l.lot.id}`, values[i] ?? 0));
      }
      const costs = sc.financial ? lotCosts() : new Map<string, bigint>();
      const origins = lotOrigins();
      const items = all
        .filter(
          (b) =>
            (!q.vaccineId || b.lot.product.vaccineId === q.vaccineId) &&
            (!q.band || C.expiryBandOf(b.daysToExpiry) === q.band),
        )
        .map((b) => {
          const key = `${b.unitId}:${b.lot.id}`;
          const mine = db.movements.filter((m) => m.unitId === b.unitId && m.lot.id === b.lot.id);
          const get = (kind: C.StockMovementKind) =>
            mine.filter((m) => m.kind === kind).reduce((s, m) => s + m.onHandDelta, 0);
          const origin = origins.get(b.lot.id);
          let kind: C.StockLotOriginKind = "unknown";
          if (origin && origin.unitId === b.unitId) kind = "receipt";
          else if (get("transfer_in") > 0) kind = "transfer";
          else if (get("opening") > 0) kind = "opening";
          else if (origin) kind = "receipt";
          const riskDoses = risk.get(key) ?? 0;
          const ticks = costs.get(b.lot.id);
          const priceCents = sc.financial ? priceOf(b.unitId, b.lot.product.vaccineId) : null;
          return {
            unitId: b.unitId,
            unitName: b.unitName,
            lot: b.lot,
            band: C.expiryBandOf(b.daysToExpiry),
            daysToExpiry: b.daysToExpiry,
            physical: b.onHand,
            available: b.available,
            reserved: b.reserved,
            quarantine: b.quarantine,
            expired: b.expired,
            blockOrigins: [
              ...new Set(
                db.blocks
                  .filter(
                    (bl) => bl.unitId === b.unitId && bl.lot.id === b.lot.id && !bl.ended && bl.dosesRemaining > 0,
                  )
                  .map((bl) => bl.origin),
              ),
            ].sort(),
            origin: {
              kind,
              receiptId: origin?.id ?? null,
              supplierId: origin?.supplier.id ?? null,
              supplierName: origin?.supplier.name ?? null,
              invoiceNumber: origin ? String(origin.invoice.number) : null,
              accessKey: origin?.invoice.accessKey ?? null,
              issuedOn: origin?.invoice.issuedOn ?? null,
              receivedAt: origin?.received.at ?? null,
              receivedBy: origin?.received.name ?? null,
            },
            ledger: {
              received: get("entry") + get("opening"),
              applied: -(get("consume") + get("application_reversal")),
              transferredOut: -get("transfer_out"),
              transferredIn: get("transfer_in"),
              lost: -get("loss"),
              adjusted: get("adjust_in") + get("adjust_out"),
              returned: -(get("return_to_supplier") + get("reversal")),
            },
            monthlyOutflow: oneDecimal(
              (Math.max(0, outflow.get(`${b.unitId}:${b.lot.product.vaccineId}`) ?? 0) / sc.days) * 30,
            ),
            riskDoses,
            money: sc.financial
              ? {
                  unitCost: ticks !== undefined ? C.ticksToUnitPrice(ticks) : null,
                  costValue: ticks !== undefined ? money(valueCents(b.onHand, ticks)) : null,
                  saleValue: priceCents !== null ? money(BigInt(b.available + b.reserved) * priceCents) : null,
                  riskValue: ticks !== undefined ? money(valueCents(riskDoses, ticks)) : null,
                  unknownCostDoses: ticks !== undefined ? 0 : b.onHand,
                }
              : null,
          };
        });
      return C.StockCenterLotListSchema.parse({ items, financial: sc.financial });
    },
  };
}
