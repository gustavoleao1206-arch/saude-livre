// API fictícia da INTELIGÊNCIA DO ESTOQUE (ADR-0045, etapa 3; 0.53.0), em memória, com as mesmas regras da API real
// (`apps/api/src/modules/stock/stock-intelligence.service.ts` e `stock-planning.ts`) e as MESMAS funções puras do
// contrato (`demandOf`, `ruptureDateOf`, `expiryRiskOf`, `stockLevelsOf`, `simulatePrice`, `abcOf`):
// - mínimo sugerido pela saída diária líquida dos últimos 90 dias (média e desvio), o prazo de entrega medido entre a
//   aprovação do pedido e o recebimento (ou o informado na tela) e o limite da validade na chegada;
// - sugestão de transferência pela falta × sobra de cada unidade no horizonte, lotes pelo FEFO com 3 dias ou mais de
//   validade e no máximo o que o destino usa antes de vencer; entre CNPJs não sugere (o repasse está desligado aqui);
// - comparativo de fornecedores pelos recebimentos fictícios (não estornados) da janela;
// - parâmetros de margem por CNPJ (gestão de preços da rede, com versão);
// - rentabilidade e curva ABC pelos preços e vendas da API fictícia do comércio (`@/mocks/commerce/store`).
// Nada daqui muda mínimo, preço, pedido ou transferência.
//
// Diferenças assumidas (o razão fictício não tem aplicações):
// - a semente traz um HISTÓRICO SINTÉTICO de saídas dos últimos 90 dias por unidade e vacina (quatro perfis: diário,
//   a cada três dias, só 20 dias e sem saída), somado às saídas lançadas no razão fictício;
// - sem transferências em trânsito nem doses vendidas de pacote pendentes (contam zero);
// - a taxa do cartão do realizado fica em zero (os títulos do cartão não estão aqui) e a configuração fiscal do CNPJ
//   vem vazia; os recortes por canal e por forma de pagamento usam a venda inteira.
import * as C from "@sl/contracts";
import type { StockData } from "@/features/stock/data";
import { getCommerceStore } from "@/mocks/commerce/store";
import { balances, hasAt, type StockState } from "./stock-state";
import { authorize, fail, now, parse, today, type SuppliesStore } from "./store";

type IntelligenceData = Pick<
  StockData,
  | "minimumSuggestions"
  | "transferSuggestions"
  | "supplierComparison"
  | "marginSettings"
  | "updateMarginSettings"
  | "profitability"
  | "abc"
>;

const DAY = 86_400_000;
const R = C.STOCK_PLANNING_RULES;
const OPEN_ORDER: readonly string[] = ["submitted", "approved", "sent", "partially_received"];
const ACTIVE_APPOINTMENT: readonly string[] = ["scheduled", "confirmed", "arrived", "in_service"];
const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;
const valueCents = (doses: number, ticks: bigint) => (BigInt(doses) * ticks + 50n) / 100n;
const money = (cents: bigint) => C.centsToMoney(cents < 0n ? 0n : cents);
const signed = (cents: bigint) => (cents < 0n ? `-${C.centsToMoney(-cents)}` : C.centsToMoney(cents));
const pctOf = (part: bigint, whole: bigint) => (whole > 0n ? round1((Number(part) / Number(whole)) * 100) : null);
const bpOf = (cents: bigint, pct: string) => (cents * C.percentToBasisPoints(pct) + 5_000n) / 10_000n;
const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name, "pt-BR");

type Settings = NonNullable<C.StockMarginSettings["settings"]>;
interface IntelligenceState {
  margins: Map<string, Settings>;
}
const states = new WeakMap<StockState, IntelligenceState>();

interface PlanLot {
  lotId: string;
  productId: string;
  tradeName: string;
  lotNumber: string;
  expiresOn: string;
  daysToExpiry: number;
  usableRaw: number;
  free: number;
}
interface Plan {
  unitId: string;
  unitName: string;
  legalEntityId: string;
  vaccineId: string;
  vaccineName: string;
  series: number[];
  d90: number;
  historyDays: number;
  scheduled: number;
  minimum: number;
  ideal: number | null;
  maximum: number | null;
  incoming: number;
  onOrder: number;
  lots: PlanLot[];
  today: string;
  horizonDays: number;
  dailyAverage: number;
  rate: number;
  demand: number;
  atRiskByLot: number[];
  expiringBeforeUse: number;
  usable: number;
  free: number;
  ruptureOn: string | null;
  shortage: number;
  surplus: number;
}

/** Perfis do histórico sintético (dia 0 = hoje, dia 89 = 89 dias atrás). */
function syntheticSeries(unitIndex: number, vaccineIndex: number): { series: number[]; historyDays: number } {
  const profile = (unitIndex + vaccineIndex) % 4;
  const series = Array.from({ length: R.historyWindowDays }, (_, i) => {
    if (i === 0) return 0;
    if (profile === 0) return 2 + ((i * 7 + vaccineIndex) % 3);
    if (profile === 1) return i % 3 === 0 ? 1 : 0;
    if (profile === 2) return i <= 20 ? 1 : 0;
    return 0;
  });
  return { series, historyDays: profile === 3 ? 0 : profile === 2 ? 21 : R.historyWindowDays };
}

export function createStockIntelligenceMock(
  session: C.SessionContext,
  db: StockState,
  supplies: SuppliesStore,
): IntelligenceData {
  const state = () => {
    let s = states.get(db);
    if (!s) states.set(db, (s = { margins: new Map() }));
    return s;
  };
  const unitById = (id: string) => session.units.find((u) => u.id === id);
  const vaccines = () => supplies.vaccines.filter((v) => v.status === "active").sort(byName);
  const productOf = (id: string) => supplies.products.find((p) => p.id === id);
  const costsAt = (unitId: string) => hasAt(session, unitId, "stock.costs.read");
  const readable = (code: C.PermissionCode) => session.units.filter((u) => hasAt(session, u.id, code)).sort(byName);
  const requireUnit = (unitId: string, code: C.PermissionCode = "stock.read") => {
    const u = unitById(unitId);
    if (!u || !hasAt(session, u.id, code)) fail("validation_failed", "unitId");
    return u;
  };

  // ------------------------------------------------------------ custos (recebimentos não estornados)
  function lotCosts() {
    const sums = new Map<string, { ticks: bigint; doses: bigint }>();
    for (const r of db.receipts.filter((r) => !r.reversed))
      for (const item of r.items)
        for (const l of item.lots) {
          const s = sums.get(l.lot.id) ?? { ticks: 0n, doses: 0n };
          s.ticks += BigInt(l.doses) * C.unitPriceToTicks(item.unitCostPerDose);
          s.doses += BigInt(l.doses);
          sums.set(l.lot.id, s);
        }
    const out = new Map<string, bigint>();
    for (const [id, s] of sums) if (s.doses > 0n) out.set(id, (s.ticks + s.doses / 2n) / s.doses);
    return out;
  }
  /** O último recebimento (não bonificado, não estornado) de cada vacina na rede. */
  function lastReceipts() {
    const out = new Map<string, { at: string; supplierId: string; supplierName: string; ticks: bigint }>();
    for (const r of db.receipts.filter((r) => !r.reversed))
      for (const item of r.items.filter((i) => !i.isBonus)) {
        const vaccineId = item.lots[0]?.lot.product.vaccineId;
        if (!vaccineId) continue;
        const current = out.get(vaccineId);
        if (!current || current.at < r.received.at)
          out.set(vaccineId, {
            at: r.received.at,
            supplierId: r.supplier.id,
            supplierName: r.supplier.name,
            ticks: C.unitPriceToTicks(item.unitCostPerDose),
          });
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

  // ------------------------------------------------------------ prazo de entrega e validade na chegada
  /** Dias entre a aprovação do pedido e o primeiro recebimento dele (amostras por fornecedor e vacina). */
  function leadTimeSamples() {
    const first = new Map<string, { supplierId: string; vaccineId: string; approved: string; at: string }>();
    for (const r of db.receipts.filter((r) => !r.reversed))
      for (const item of r.items) {
        if (item.orderNumber === null) continue;
        const order = supplies.orders.find((o) => o.number === item.orderNumber && o.unitId === r.unitId);
        const vaccineId = item.lots[0]?.lot.product.vaccineId;
        if (!order?.approved || !vaccineId) continue;
        const key = `${order.id}:${vaccineId}`;
        const current = first.get(key);
        if (!current || r.received.at < current.at)
          first.set(key, { supplierId: order.supplier.id, vaccineId, approved: order.approved.at, at: r.received.at });
      }
    return [...first.values()].map((s) => ({
      supplierId: s.supplierId,
      vaccineId: s.vaccineId,
      days: Math.max(0, round1((Date.parse(s.at) - Date.parse(s.approved)) / DAY)),
    }));
  }
  function leadTimeOf(
    samples: ReturnType<typeof leadTimeSamples>,
    supplierId: string | null,
    vaccineId: string,
  ): (C.LeadTime & { stdDev: number }) | null {
    const tries: [C.LeadTimeBase, (s: (typeof samples)[number]) => boolean][] = [
      ["supplier_vaccine", (s) => s.supplierId === supplierId && s.vaccineId === vaccineId],
      ["supplier", (s) => s.supplierId === supplierId],
      ["vaccine", (s) => s.vaccineId === vaccineId],
    ];
    for (const [basis, match] of tries) {
      if (basis !== "vaccine" && supplierId === null) continue;
      const list = samples.filter(match).map((s) => s.days);
      if (list.length === 0) continue;
      const mean = list.reduce((a, b) => a + b, 0) / list.length;
      const variance = list.reduce((a, b) => a + (b - mean) ** 2, 0) / list.length;
      return { days: round1(mean), samples: list.length, basis, stdDev: Math.sqrt(variance) };
    }
    return null;
  }
  /** Validade média na chegada (dias), por vacina, nos recebimentos do último ano. */
  function shelfLifeOnArrival(unitIds: readonly string[] | null) {
    const since = new Date(Date.parse(now()) - R.leadTimeWindowDays * DAY).toISOString();
    const sums = new Map<string, { days: number; doses: number }>();
    for (const r of db.receipts.filter((r) => !r.reversed && r.received.at >= since))
      if (!unitIds || unitIds.includes(r.unitId))
        for (const item of r.items)
          for (const l of item.lots) {
            const s = sums.get(l.lot.product.vaccineId) ?? { days: 0, doses: 0 };
            s.days += daysBetween(r.received.at.slice(0, 10), l.lot.expiresOn) * l.doses;
            s.doses += l.doses;
            sums.set(l.lot.product.vaccineId, s);
          }
    return new Map([...sums].filter(([, s]) => s.doses > 0).map(([id, s]) => [id, Math.round(s.days / s.doses)]));
  }

  // ------------------------------------------------------------ planejamento (falta, sobra, ruptura)
  function plansOf(units: readonly C.SessionUnit[], horizonDays: number, onlyVaccine?: string): Plan[] {
    const list = vaccines().filter((v) => !onlyVaccine || v.id === onlyVaccine);
    const allVaccines = vaccines();
    const out: Plan[] = [];
    for (const u of units) {
      const unitIndex = session.units.findIndex((x) => x.id === u.id);
      const day = today(session, u.id);
      const unitBalances = balances(db, session, u.id);
      for (const v of list) {
        const synthetic = syntheticSeries(unitIndex, allVaccines.indexOf(v));
        const series = [...synthetic.series];
        let historyDays = synthetic.historyDays;
        for (const m of db.movements) {
          if (m.unitId !== u.id || m.lot.product.vaccineId !== v.id) continue;
          const ago = daysBetween(today(session, u.id).slice(0, 10), m.recorded.at.slice(0, 10));
          const i = -ago;
          historyDays = Math.max(historyDays, Math.min(R.historyWindowDays, Math.max(1, i + 1)));
          if ((m.kind === "consume" || m.kind === "application_reversal") && i >= 0 && i < series.length)
            series[i] = Math.max(0, series[i]! - m.onHandDelta);
        }
        const d90 = series.reduce((a, b) => a + b, 0);
        const lots: PlanLot[] = unitBalances
          .filter((b) => b.lot.product.vaccineId === v.id && b.onHand > 0 && b.daysToExpiry >= 0)
          .sort((a, b) => a.lot.expiresOn.localeCompare(b.lot.expiresOn) || a.lot.id.localeCompare(b.lot.id))
          .map((b) => ({
            lotId: b.lot.id,
            productId: b.lot.product.id,
            tradeName: b.lot.product.tradeName,
            lotNumber: b.lot.lotNumber,
            expiresOn: b.lot.expiresOn,
            daysToExpiry: b.daysToExpiry,
            usableRaw: Math.max(0, b.onHand - b.blocked),
            free: Math.max(0, b.available),
          }));
        const horizonEnd = addDays(day, horizonDays);
        const scheduled = db.reservations.filter(
          (r) =>
            r.unitId === u.id &&
            r.vaccineId === v.id &&
            ACTIVE_APPOINTMENT.includes(r.appointmentStatus) &&
            r.startsAt.slice(0, 10) >= day &&
            r.startsAt.slice(0, 10) <= horizonEnd,
        ).length;
        let onOrder = 0;
        for (const o of supplies.orders.filter((o) => o.unitId === u.id && OPEN_ORDER.includes(o.status)))
          for (const item of o.items)
            if (productOf(item.productId)?.vaccineId === v.id) onOrder += Math.max(0, item.doses - item.receivedDoses);
        const minimums = db.minimums[u.id]?.find((m) => m.vaccineId === v.id);
        const minimum = minimums?.minDoses ?? 0;
        if (d90 === 0 && minimum === 0 && lots.length === 0 && scheduled === 0 && onOrder === 0) continue;
        // Mesma conta de `planOf` (API).
        const dailyAverage = historyDays > 0 ? round2(d90 / historyDays) : 0;
        const rate = Math.max(dailyAverage, scheduled / horizonDays);
        const demand = C.demandOf(dailyAverage, horizonDays, scheduled);
        const available = lots.reduce((s, l) => s + l.usableRaw, 0);
        const atRiskByLot =
          rate > 0
            ? C.expiryRiskOf(
                lots.map((l) => ({ doses: l.usableRaw, daysToExpiry: l.daysToExpiry })),
                rate,
              )
            : lots.map((l) => (l.daysToExpiry < horizonDays ? l.usableRaw : 0));
        const expiringBeforeUse = atRiskByLot.reduce((s, n) => s + n, 0);
        const usable = Math.max(0, available - expiringBeforeUse);
        const free = lots.reduce((s, l) => s + l.free, 0);
        out.push({
          unitId: u.id,
          unitName: u.name,
          legalEntityId: u.legalEntityId,
          vaccineId: v.id,
          vaccineName: v.name,
          series,
          d90,
          historyDays,
          scheduled,
          minimum,
          ideal: minimums?.idealDoses ?? null,
          maximum: minimums?.maxDoses ?? null,
          incoming: 0,
          onOrder,
          lots,
          today: day,
          horizonDays,
          dailyAverage,
          rate,
          demand,
          atRiskByLot,
          expiringBeforeUse,
          usable,
          free,
          ruptureOn: C.ruptureDateOf(day, usable, rate),
          shortage: Math.max(0, demand + minimum - usable - onOrder),
          surplus: Math.min(free, Math.max(0, usable - demand - minimum) + expiringBeforeUse),
        });
      }
    }
    return out;
  }

  // ------------------------------------------------------------ parâmetros de margem
  const entitiesOf = (units: readonly C.SessionUnit[]) => {
    const seen = new Map<string, C.SessionUnit>();
    for (const u of units) if (!seen.has(u.legalEntityId)) seen.set(u.legalEntityId, u);
    return [...seen.values()].sort((a, b) => a.legalEntityName.localeCompare(b.legalEntityName, "pt-BR"));
  };
  const settingsView = (u: C.SessionUnit): C.StockMarginSettings => ({
    legalEntityId: u.legalEntityId,
    legalEntityName: u.legalEntityName,
    cnpj: u.legalEntityCnpj,
    settings: structuredClone(state().margins.get(u.legalEntityId) ?? null),
    fiscal: null,
  });
  const canManage = () => session.networkPermissions.includes("sales.prices.manage");

  // ------------------------------------------------------------ escopo da rentabilidade e da ABC
  function scopeOf(unitId: string | undefined, periodDays: string, financial: boolean) {
    const code: C.PermissionCode = financial ? "stock.costs.read" : "stock.read";
    let units: C.SessionUnit[];
    if (unitId) {
      const u = requireUnit(unitId);
      if (!hasAt(session, u.id, code)) fail("access.forbidden");
      units = [u];
    } else {
      units = readable(code);
      if (units.length === 0) fail("access.forbidden");
    }
    const days = Number(periodDays);
    const to = today(session, units[0]!.id);
    return { units, consolidated: !unitId, periodDays: days, from: addDays(to, -days), to };
  }
  type Scope = ReturnType<typeof scopeOf>;
  type Params = { raw: Settings; target: number | null; minimum: number | null };
  const paramsOf = (s: Settings | undefined): Params | null =>
    s
      ? {
          raw: s,
          target: s.targetMarginPct === null ? null : Number(s.targetMarginPct),
          minimum: s.minimumMarginPct === null ? null : Number(s.minimumMarginPct),
        }
      : null;

  interface Acc {
    doses: number;
    single: number;
    revenue: bigint;
    cmv: bigint;
    fees: bigint;
    taxes: bigint;
    commissions: bigint;
    other: bigint;
    missing: boolean;
  }
  const newAcc = (): Acc => ({
    doses: 0,
    single: 0,
    revenue: 0n,
    cmv: 0n,
    fees: 0n,
    taxes: 0n,
    commissions: 0n,
    other: 0n,
    missing: false,
  });
  const addAcc = (to: Acc, from: Acc) => {
    to.doses += from.doses;
    to.single += from.single;
    to.revenue += from.revenue;
    to.cmv += from.cmv;
    to.fees += from.fees;
    to.taxes += from.taxes;
    to.commissions += from.commissions;
    to.other += from.other;
    to.missing ||= from.missing;
  };
  const realizedOf = (a: Acc): C.StockRealized => {
    const gross = a.revenue - a.cmv;
    const contribution = a.missing ? null : gross - a.fees - a.taxes - a.commissions - a.other;
    return {
      doses: a.doses,
      singleDoses: a.single,
      packageDoses: 0,
      revenue: money(a.revenue),
      cmv: money(a.cmv),
      cardFees: money(a.fees),
      taxes: a.missing ? null : money(a.taxes),
      commissions: a.missing ? null : money(a.commissions),
      otherVariable: a.missing ? null : money(a.other),
      grossProfit: signed(gross),
      contribution: contribution === null ? null : signed(contribution),
      grossMarginPct: pctOf(gross, a.revenue),
      contributionMarginPct: contribution === null ? null : pctOf(contribution, a.revenue),
    };
  };

  interface VaccineMetrics {
    vaccineId: string;
    vaccineName: string;
    manufacturers: Set<string>;
    priceMin: bigint | null;
    priceMax: bigint | null;
    avgTicks: bigint | null;
    lastTicks: bigint | null;
    usable: number;
    capitalCents: bigint;
    stockSaleCents: bigint;
    applied: number;
    realized: Acc;
  }
  function metrics(scope: Scope, params: Map<string, Params>) {
    const costs = lotCosts();
    const last = lastReceipts();
    const out = new Map<string, VaccineMetrics>();
    const of = (vaccineId: string, name: string) => {
      let v = out.get(vaccineId);
      if (!v)
        out.set(
          vaccineId,
          (v = {
            vaccineId,
            vaccineName: name,
            manufacturers: new Set(),
            priceMin: null,
            priceMax: null,
            avgTicks: null,
            lastTicks: last.get(vaccineId)?.ticks ?? null,
            usable: 0,
            capitalCents: 0n,
            stockSaleCents: 0n,
            applied: 0,
            realized: newAcc(),
          }),
        );
      return v;
    };
    const known = new Map<string, { cents: bigint; doses: number }>();
    for (const u of scope.units) {
      for (const b of balances(db, session, u.id)) {
        if (b.onHand <= 0 || b.daysToExpiry < 0) continue;
        const v = of(b.lot.product.vaccineId, productOf(b.lot.product.id)?.vaccineName ?? "");
        v.manufacturers.add(b.lot.product.manufacturer);
        const usable = Math.max(0, b.onHand - b.blocked);
        v.usable += usable;
        const ticks = costs.get(b.lot.id);
        if (ticks !== undefined) {
          v.capitalCents += valueCents(usable, ticks);
          const k = known.get(v.vaccineId) ?? { cents: 0n, doses: 0 };
          k.cents += valueCents(usable, ticks);
          k.doses += usable;
          known.set(v.vaccineId, k);
        }
        const price = priceOf(u.id, v.vaccineId);
        if (price !== null) v.stockSaleCents += BigInt(usable) * price;
      }
      for (const v of vaccines()) {
        const price = priceOf(u.id, v.id);
        if (price === null) continue;
        const m = of(v.id, v.name);
        m.priceMin = m.priceMin === null || price < m.priceMin ? price : m.priceMin;
        m.priceMax = m.priceMax === null || price > m.priceMax ? price : m.priceMax;
      }
      for (const m of db.movements) {
        if (m.unitId !== u.id || (m.kind !== "consume" && m.kind !== "application_reversal")) continue;
        const at = today(session, u.id) === m.recorded.at.slice(0, 10) ? scope.to : m.recorded.at.slice(0, 10);
        if (at <= scope.from || at > scope.to) continue;
        of(m.lot.product.vaccineId, productOf(m.lot.product.id)?.vaccineName ?? "").applied -= m.onHandDelta;
      }
    }
    for (const [id, k] of known)
      if (k.doses > 0) out.get(id)!.avgTicks = (k.cents * 100n + BigInt(k.doses) / 2n) / BigInt(k.doses);
    // Vendas confirmadas (avulsas) no período: receita líquida, CMV pelo custo médio, estimativas pelas alíquotas.
    const unitIds = new Set(scope.units.map((u) => u.id));
    const breakdown = { unit: new Map<string, Acc>(), method: new Map<string, Acc>(), month: new Map<string, Acc>() };
    const manufacturer = new Map<string, Acc>();
    let missingCost = false;
    for (const sale of getCommerceStore(session).sales) {
      if (!unitIds.has(sale.unitId) || !sale.confirmed || sale.cancelled) continue;
      const day = sale.confirmed.at.slice(0, 10);
      if (day <= scope.from || day > scope.to) continue;
      const p = params.get(unitById(sale.unitId)!.legalEntityId) ?? null;
      const saleAcc = newAcc();
      for (const item of sale.items) {
        if (item.itemKind !== "vaccine") continue;
        const doses = item.quantity - item.cancelledQuantity;
        if (doses <= 0) continue;
        const v = of(item.itemId, item.itemName);
        const revenue = C.moneyToCents(item.total);
        const ticks = v.avgTicks ?? v.lastTicks;
        if (ticks === null) missingCost = true;
        const a = newAcc();
        a.doses = doses;
        a.single = doses;
        a.revenue = revenue;
        a.cmv = ticks === null ? 0n : valueCents(doses, ticks);
        if (p) {
          a.taxes = bpOf(revenue, p.raw.taxPct);
          a.commissions = bpOf(revenue, p.raw.commissionPct);
          a.other = bpOf(revenue, p.raw.otherVariablePct);
        } else a.missing = true;
        addAcc(v.realized, a);
        addAcc(saleAcc, a);
        const mf = productOf(supplies.products.find((x) => x.vaccineId === item.itemId)?.id ?? "")?.manufacturer;
        if (mf) {
          const acc = manufacturer.get(mf) ?? newAcc();
          addAcc(acc, a);
          manufacturer.set(mf, acc);
        }
      }
      if (saleAcc.doses === 0) continue;
      const put = (map: Map<string, Acc>, key: string) => {
        const acc = map.get(key) ?? newAcc();
        addAcc(acc, saleAcc);
        map.set(key, acc);
      };
      put(breakdown.unit, sale.unitId);
      put(breakdown.month, day.slice(0, 7));
      const methods = [...new Set(sale.payments.map((x) => x.method))];
      put(breakdown.method, methods.length === 1 ? methods[0]! : methods.length === 0 ? "unpaid" : methods.sort()[0]!);
    }
    return { vaccines: out, breakdown, manufacturer, missingCost };
  }
  const breakdownOf = (key: string, label: string, a: Acc) => {
    const r = realizedOf(a);
    return {
      key,
      label,
      revenue: r.revenue,
      cardFees: r.cardFees,
      contribution: r.contribution,
      contributionMarginPct: r.contributionMarginPct,
      grossMarginPct: r.grossMarginPct,
    };
  };

  function rowOf(v: VaccineMetrics, p: Params | null): C.StockProfitabilityRow {
    const price = v.priceMin;
    const cost = v.avgTicks ?? v.lastTicks;
    const alerts: C.StockMarginAlert[] = [];
    if (price === null) alerts.push("no_price");
    if (cost === null) alerts.push("no_cost");
    if (!p) alerts.push("no_settings");
    const priceText = price === null ? null : C.centsToMoney(price);
    const sim = (ticks: bigint | null) =>
      ticks === null || !p
        ? null
        : C.simulatePrice({
            costPerDose: C.ticksToUnitPrice(ticks),
            taxPct: p.raw.taxPct,
            commissionPct: p.raw.commissionPct,
            otherPct: p.raw.otherVariablePct,
            targetMarginPct: String(p.target ?? 0),
            minimumMarginPct: String(p.minimum ?? 0),
            cardFeePct: { debit: null, credit: null, installment: null },
            currentPrice: priceText,
            discountPct: "0",
          });
    const avg = sim(cost);
    const contributionMarginPct = avg?.currentMargin.cash ?? null;
    const lastCostContributionPct = sim(v.lastTicks)?.currentMargin.cash ?? null;
    let status: C.StockMarginStatus = "unknown";
    if (contributionMarginPct !== null && p && (p.target !== null || p.minimum !== null)) {
      if (p.minimum !== null && contributionMarginPct < p.minimum) status = "below_minimum";
      else if (p.target !== null && contributionMarginPct < p.target) status = "below_target";
      else status = "above_target";
    }
    if (status === "below_minimum") alerts.push("below_minimum");
    if (
      p?.minimum !== null &&
      p?.minimum !== undefined &&
      status !== "below_minimum" &&
      lastCostContributionPct !== null &&
      lastCostContributionPct < p.minimum
    )
      alerts.push("last_cost_drops_margin");
    const costCents = cost === null ? null : Number(cost) / 100;
    return {
      vaccineId: v.vaccineId,
      vaccineName: v.vaccineName,
      manufacturers: [...v.manufacturers].sort(),
      price: priceText,
      priceMax: v.priceMax === null ? null : C.centsToMoney(v.priceMax),
      averageCost: v.avgTicks === null ? null : C.ticksToUnitPrice(v.avgTicks),
      lastCost: v.lastTicks === null ? null : C.ticksToUnitPrice(v.lastTicks),
      usableDoses: v.usable,
      capital: money(v.capitalCents),
      stockSaleValue: money(v.stockSaleCents),
      grossMarginPct:
        price !== null && costCents !== null && price > 0n
          ? round1(((Number(price) - costCents) / Number(price)) * 100)
          : null,
      markupPct:
        price !== null && costCents !== null && costCents > 0 ? round1((Number(price) / costCents - 1) * 100) : null,
      contributionMarginPct,
      lastCostContributionPct,
      targetPrice: p?.target !== null && p?.target !== undefined ? (avg?.recommended.cash ?? null) : null,
      realized: realizedOf(v.realized),
      status,
      alerts,
    };
  }

  return {
    async minimumSuggestions(query) {
      await authorize(session, "stock.read");
      const q = parse(C.StockMinimumSuggestionQuerySchema, query);
      const u = requireUnit(q.unitId);
      const informed = q.leadTimeDays ?? null;
      const override = q.leadTimeOverride === "true" && informed !== null;
      const samples = leadTimeSamples();
      const last = lastReceipts();
      const shelf = shelfLifeOnArrival(null);
      const items = plansOf([u], q.cycleDays)
        .filter((r) => r.d90 > 0 || r.minimum > 0 || r.ideal !== null || r.maximum !== null || r.lots.length > 0)
        .map((r): C.StockMinimumSuggestion => {
          const series = r.series.slice(0, r.historyDays);
          const outflowDays = series.filter((n) => n > 0).length;
          const mean = r.historyDays > 0 ? r.d90 / r.historyDays : 0;
          const variance =
            series.length > 0 ? series.reduce((a, n) => a + (n - mean) ** 2, 0) / Math.max(1, series.length) : 0;
          const stdDev = Math.sqrt(variance);
          const measured = leadTimeOf(samples, last.get(r.vaccineId)?.supplierId ?? null, r.vaccineId);
          const useInformed = informed !== null && (override || !measured);
          const leadTimeUsed = useInformed ? informed : measured ? measured.days : null;
          const leadTimeStdDev = useInformed ? 0 : (measured?.stdDev ?? 0);
          const shelfLifeDays = shelf.get(r.vaccineId) ?? null;
          const warnings: C.StockMinimumWarning[] = [];
          if (r.scheduled > Math.ceil(mean * q.cycleDays)) warnings.push("schedule_above_average");
          let s: C.StockMinimumSuggestionState = "ok";
          if (r.d90 <= 0) s = "no_outflow";
          else if (r.historyDays < R.minHistoryDays || outflowDays < R.minOutflowDays) s = "insufficient_history";
          else if (leadTimeUsed === null) s = "lead_time_unknown";
          let suggested: C.StockMinimumSuggestion["suggested"] = null;
          if (s === "ok" && leadTimeUsed !== null) {
            const levels = C.stockLevelsOf({
              mean,
              stdDev,
              leadTimeDays: leadTimeUsed,
              leadTimeStdDev,
              serviceLevel: q.serviceLevel,
              cycleDays: q.cycleDays,
              shelfLifeCap: shelfLifeDays === null ? null : mean * Math.max(0, shelfLifeDays - R.shelfLifeMarginDays),
            });
            suggested = {
              safety: levels.safety,
              minimum: levels.reorderPoint,
              ideal: levels.ideal,
              maximum: levels.maximum,
              cappedByShelfLife: levels.cappedByShelfLife,
            };
            if (levels.cappedByShelfLife) warnings.push("shelf_life_cap");
            if (!useInformed && measured?.samples === 1) warnings.push("single_lead_time_sample");
          }
          return {
            vaccineId: r.vaccineId,
            vaccineName: r.vaccineName,
            current: { minimum: r.minimum > 0 ? r.minimum : null, ideal: r.ideal, maximum: r.maximum },
            state: s,
            inputs: {
              historyDays: r.historyDays,
              outflowDays,
              outflow: r.d90,
              dailyMean: round2(mean),
              dailyStdDev: round2(stdDev),
              leadTime: measured ? { days: measured.days, samples: measured.samples, basis: measured.basis } : null,
              leadTimeStdDev: round2(leadTimeStdDev),
              leadTimeUsed,
              leadTimeSource: leadTimeUsed === null ? null : useInformed ? "informed" : "history",
              shelfLifeDays,
              scheduledNextCycle: r.scheduled,
            },
            suggested,
            warnings,
          };
        })
        .sort((a, b) => a.vaccineName.localeCompare(b.vaccineName, "pt-BR"));
      return C.StockMinimumSuggestionListSchema.parse({
        unitId: u.id,
        today: today(session, u.id),
        serviceLevel: q.serviceLevel,
        z: C.SERVICE_LEVEL_Z[q.serviceLevel],
        cycleDays: q.cycleDays,
        leadTimeInformed: informed,
        capacityKnown: false,
        canApply: hasAt(session, u.id, "stock.settings.manage"),
        items,
      });
    },

    async transferSuggestions(query) {
      await authorize(session, "stock.read");
      const q = parse(C.StockTransferSuggestionQuerySchema, query);
      const units = readable("stock.read");
      if (units.length === 0) fail("access.forbidden");
      if (q.toUnitId && !units.some((u) => u.id === q.toUnitId)) fail("validation_failed", "toUnitId");
      const plans = plansOf(units, q.horizonDays, q.vaccineId);
      const last = lastReceipts();
      const financial = units.every((u) => costsAt(u.id));
      // Mesma conta de `transferPlan` (API), com o repasse entre CNPJs desligado.
      const items: C.StockTransferSuggestion[] = [];
      let skippedCrossEntity = 0;
      const byVaccine = new Map<string, Plan[]>();
      for (const p of plans) byVaccine.set(p.vaccineId, [...(byVaccine.get(p.vaccineId) ?? []), p]);
      for (const list of byVaccine.values()) {
        const needs = list
          .filter((p) => p.shortage > 0)
          .sort(
            (a, b) =>
              (a.ruptureOn ?? "9999-12-31").localeCompare(b.ruptureOn ?? "9999-12-31") ||
              b.shortage - a.shortage ||
              a.unitId.localeCompare(b.unitId),
          );
        const sources = list
          .filter((p) => p.surplus > 0)
          .sort(
            (a, b) =>
              b.expiringBeforeUse - a.expiringBeforeUse || b.surplus - a.surplus || a.unitId.localeCompare(b.unitId),
          );
        const sourceLeft = new Map(sources.map((s) => [s.unitId, s.surplus]));
        const lotLeft = new Map<string, number>();
        for (const s of sources) for (const l of s.lots) lotLeft.set(`${s.unitId}:${l.lotId}`, l.free);
        for (const need of needs) {
          let remaining = need.shortage;
          let receivedByDest = 0;
          for (const src of sources) {
            if (remaining <= 0) break;
            if (src.unitId === need.unitId) continue;
            const left = sourceLeft.get(src.unitId) ?? 0;
            if (left <= 0) continue;
            if (src.legalEntityId !== need.legalEntityId) {
              skippedCrossEntity += 1;
              continue;
            }
            const taken: C.StockTransferSuggestion["lots"] = [];
            let total = 0;
            src.lots.forEach((lot, i) => {
              if (remaining - total <= 0 || left - total <= 0) return;
              if (lot.daysToExpiry < R.transferMinDaysToExpiry) return;
              const key = `${src.unitId}:${lot.lotId}`;
              const free = lotLeft.get(key) ?? 0;
              if (free <= 0) return;
              const destCapacity =
                need.rate > 0
                  ? Math.floor(need.rate * (lot.daysToExpiry + 1)) - need.usable - receivedByDest - total
                  : lot.daysToExpiry >= need.horizonDays
                    ? Number.POSITIVE_INFINITY
                    : 0;
              const n = Math.min(remaining - total, left - total, free, Math.max(0, destCapacity));
              if (n <= 0) return;
              lotLeft.set(key, free - n);
              total += n;
              taken.push({
                lotId: lot.lotId,
                productId: lot.productId,
                tradeName: lot.tradeName,
                lotNumber: lot.lotNumber,
                expiresOn: lot.expiresOn,
                daysToExpiry: lot.daysToExpiry,
                doses: n,
                atRiskAtOrigin: Math.min(n, src.atRiskByLot[i] ?? 0),
              });
            });
            if (total <= 0) continue;
            sourceLeft.set(src.unitId, left - total);
            remaining -= total;
            receivedByDest += total;
            const reasons: C.StockTransferReason[] = [];
            if (
              need.usable < need.demand ||
              (need.ruptureOn !== null && daysBetween(need.today, need.ruptureOn) < need.horizonDays)
            )
              reasons.push("rupture");
            if (need.usable < need.demand + need.minimum && !reasons.includes("rupture")) reasons.push("below_minimum");
            if (taken.some((l) => l.atRiskAtOrigin > 0)) reasons.push("expiry_risk");
            if (reasons.length === 0) reasons.push("below_minimum");
            if (q.toUnitId && need.unitId !== q.toUnitId) continue;
            const side = (p: Plan) => ({
              unitId: p.unitId,
              unitName: p.unitName,
              usable: p.usable,
              demand: p.demand,
              minimum: p.minimum,
              dailyAverage: p.dailyAverage,
              ruptureOn: p.ruptureOn,
            });
            const ticks = last.get(need.vaccineId)?.ticks ?? null;
            items.push({
              vaccineId: need.vaccineId,
              vaccineName: need.vaccineName,
              from: { ...side(src), atRisk: src.expiringBeforeUse, surplus: left },
              to: { ...side(need), shortage: need.shortage, incoming: need.incoming, onOrder: need.onOrder },
              doses: total,
              reasons,
              lots: taken,
              crossEntity: false,
              avoidedPurchase:
                costsAt(src.unitId) && costsAt(need.unitId) && ticks !== null
                  ? C.centsToMoney(valueCents(total, ticks))
                  : null,
              canRequest: hasAt(session, need.unitId, "stock.transfer.request"),
              canDispatch: hasAt(session, src.unitId, "stock.transfer"),
            });
          }
        }
      }
      items.sort(
        (a, b) =>
          (a.to.ruptureOn ?? "9999-12-31").localeCompare(b.to.ruptureOn ?? "9999-12-31") ||
          a.vaccineName.localeCompare(b.vaccineName, "pt-BR"),
      );
      return C.StockTransferSuggestionListSchema.parse({
        horizonDays: q.horizonDays,
        today: today(session),
        crossEntityEnabled: false,
        skippedCrossEntity,
        financial,
        items,
      });
    },

    async supplierComparison(query) {
      await authorize(session, "stock.costs.read");
      const q = parse(C.StockSupplierComparisonQuerySchema, query);
      const units = readable("stock.costs.read");
      if (units.length === 0) fail("access.forbidden");
      const to = today(session);
      const from = addDays(to, -q.months * 30);
      const unitIds = new Set(units.map((u) => u.id));
      const samples = leadTimeSamples();
      interface Offer {
        supplierId: string;
        supplierName: string;
        receipts: Set<string>;
        doses: number;
        bonusDoses: number;
        last: { at: string; ticks: bigint } | null;
        min: bigint | null;
        max: bigint | null;
        costCents: bigint;
        paidDoses: number;
        freightCents: bigint;
        productCents: bigint;
        shelfDays: number;
        shelfDoses: number;
        refusals: number;
        variance: number;
        outOfRange: Set<string>;
        months: Map<string, { cents: bigint; doses: number }>;
      }
      const byVaccine = new Map<string, { name: string; offers: Map<string, Offer> }>();
      for (const r of db.receipts.filter((r) => !r.reversed && unitIds.has(r.unitId))) {
        const day = r.received.at.slice(0, 10);
        if (day <= from || day > to) continue;
        for (const item of r.items) {
          const lot0 = item.lots[0]?.lot;
          if (!lot0) continue;
          const vaccineId = lot0.product.vaccineId;
          if (q.vaccineId && vaccineId !== q.vaccineId) continue;
          const v = byVaccine.get(vaccineId) ?? { name: item.vaccineName, offers: new Map<string, Offer>() };
          byVaccine.set(vaccineId, v);
          const o: Offer = v.offers.get(r.supplier.id) ?? {
            supplierId: r.supplier.id,
            supplierName: r.supplier.name,
            receipts: new Set(),
            doses: 0,
            bonusDoses: 0,
            last: null,
            min: null,
            max: null,
            costCents: 0n,
            paidDoses: 0,
            freightCents: 0n,
            productCents: 0n,
            shelfDays: 0,
            shelfDoses: 0,
            refusals: 0,
            variance: 0,
            outOfRange: new Set(),
            months: new Map(),
          };
          v.offers.set(r.supplier.id, o);
          o.receipts.add(r.id);
          if (r.arrivalOutOfRange) o.outOfRange.add(r.id);
          for (const l of item.lots) {
            o.shelfDays += daysBetween(day, l.lot.expiresOn) * l.doses;
            o.shelfDoses += l.doses;
          }
          if (item.isBonus) {
            o.bonusDoses += item.doses;
            continue;
          }
          const ticks = C.unitPriceToTicks(item.unitCostPerDose);
          o.doses += item.doses;
          o.paidDoses += item.doses;
          o.costCents += C.moneyToCents(item.acquisitionCost);
          o.min = o.min === null || ticks < o.min ? ticks : o.min;
          o.max = o.max === null || ticks > o.max ? ticks : o.max;
          if (!o.last || o.last.at < r.received.at) o.last = { at: r.received.at, ticks };
          if (item.priceVariancePercent !== null && Math.abs(item.priceVariancePercent) > R.priceVarianceAlertPct)
            o.variance += 1;
          const month = day.slice(0, 7);
          const m = o.months.get(month) ?? { cents: 0n, doses: 0 };
          m.cents += C.moneyToCents(item.acquisitionCost);
          m.doses += item.doses;
          o.months.set(month, m);
        }
        for (const refusal of r.refusals) {
          const vaccineId = productOf(refusal.productId)?.vaccineId;
          const o = vaccineId ? byVaccine.get(vaccineId)?.offers.get(r.supplier.id) : undefined;
          if (o) o.refusals += 1;
        }
      }
      const perDose = (cents: bigint, doses: number) => (doses > 0 ? (cents * 100n) / BigInt(doses) : 0n);
      const vaccinesOut = [...byVaccine.entries()]
        .map(([vaccineId, v]) => {
          const offers = [...v.offers.values()]
            .filter((o) => o.last !== null)
            .map((o): C.StockSupplierOffer => {
              const lt = leadTimeOf(samples, o.supplierId, vaccineId);
              return {
                supplierId: o.supplierId,
                supplierName: o.supplierName,
                receipts: o.receipts.size,
                doses: o.doses,
                bonusDoses: o.bonusDoses,
                lastCost: C.ticksToUnitPrice(o.last!.ticks),
                lastReceivedAt: o.last!.at,
                minCost: C.ticksToUnitPrice(o.min!),
                maxCost: C.ticksToUnitPrice(o.max!),
                averageCost: C.ticksToUnitPrice(perDose(o.costCents, o.paidDoses)),
                freightPct: o.productCents > 0n ? round1(Number((o.freightCents * 1000n) / o.productCents) / 10) : 0,
                leadTime:
                  lt && lt.basis === "supplier_vaccine"
                    ? { days: lt.days, samples: lt.samples, basis: lt.basis }
                    : null,
                shelfLifeDays: o.shelfDoses > 0 ? Math.round(o.shelfDays / o.shelfDoses) : null,
                paymentTermDays: null,
                refusals: o.refusals,
                priceVarianceAlerts: o.variance,
                outOfRangeArrivals: o.outOfRange.size,
                returns: 0,
                monthly: [...o.months.entries()]
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([month, m]) => ({
                    month,
                    averageCost: C.ticksToUnitPrice(perDose(m.cents, m.doses)),
                    doses: m.doses,
                  })),
                bestIn: [],
              };
            });
          // O melhor em cada critério, só com dois fornecedores ou mais e dois valores ou mais.
          const best = (
            criterion: C.SupplierCriterion,
            valueOf: (o: C.StockSupplierOffer) => number | null,
            low: boolean,
          ) => {
            const values = offers.map(valueOf);
            if (offers.length < 2 || values.filter((x) => x !== null).length < 2) return;
            const target = (low ? Math.min : Math.max)(...values.filter((x): x is number => x !== null));
            offers.forEach((o, i) => {
              if (values[i] === target) o.bestIn.push(criterion);
            });
          };
          best("last_cost", (o) => Number(o.lastCost), true);
          best("average_cost", (o) => Number(o.averageCost), true);
          best("lead_time", (o) => o.leadTime?.days ?? null, true);
          best("shelf_life", (o) => o.shelfLifeDays, false);
          best("payment_term", (o) => o.paymentTermDays, false);
          best("issues", (o) => o.refusals + o.priceVarianceAlerts + o.outOfRangeArrivals + o.returns, true);
          offers.sort(
            (a, b) => Number(a.averageCost) - Number(b.averageCost) || a.supplierName.localeCompare(b.supplierName),
          );
          return { vaccineId, vaccineName: v.name, suppliers: offers };
        })
        .filter((v) => v.suppliers.length > 0)
        .sort((a, b) => a.vaccineName.localeCompare(b.vaccineName, "pt-BR"));
      return C.StockSupplierComparisonSchema.parse({
        from,
        to,
        units: units.map((u) => ({ id: u.id, name: u.name })),
        vaccines: vaccinesOut,
      });
    },

    async marginSettings() {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (!session.permissions.includes("stock.costs.read") && !canManage()) fail("access.forbidden");
      const units = canManage() ? session.units : readable("stock.costs.read");
      return C.StockMarginSettingsListSchema.parse({
        canManage: canManage(),
        items: entitiesOf(units).map(settingsView),
      });
    },

    async updateMarginSettings(legalEntityId, input) {
      await authorize(session, "sales.prices.manage", true);
      const body = parse(C.StockMarginSettingsUpdateRequestSchema, input);
      const unit = session.units.find((u) => u.legalEntityId === legalEntityId);
      if (!unit) fail("resource.not_found");
      const margins = state().margins;
      const current = margins.get(legalEntityId);
      if ((current ? current.version : undefined) !== body.version) fail("resource.version_conflict");
      const pct = (v: string | null) => (v === null ? null : C.basisPointsToPercent(C.percentToBasisPoints(v)));
      margins.set(legalEntityId, {
        taxPct: pct(body.taxPct)!,
        commissionPct: pct(body.commissionPct)!,
        otherVariablePct: pct(body.otherVariablePct)!,
        targetMarginPct: pct(body.targetMarginPct),
        minimumMarginPct: pct(body.minimumMarginPct),
        notes: body.notes,
        version: (current?.version ?? 0) + 1,
        updated: { userId: session.user.id, name: session.user.name, at: now() },
      });
      return C.StockMarginSettingsSchema.parse(settingsView(unit));
    },

    async profitability(query) {
      await authorize(session, "stock.costs.read");
      const q = parse(C.StockProfitabilityQuerySchema, query);
      const scope = scopeOf(q.unitId, q.periodDays, true);
      const entities = entitiesOf(scope.units);
      const settings = entities.map(settingsView);
      const params = new Map<string, Params>();
      for (const s of settings) {
        const p = paramsOf(s.settings ?? undefined);
        if (p) params.set(s.legalEntityId, p);
      }
      const m = metrics(scope, params);
      const notes: string[] = [];
      const missing = settings.filter((s) => !s.settings);
      if (missing.length > 0)
        notes.push(
          `Sem tributos e custos variáveis cadastrados para ${missing.map((s) => s.legalEntityName).join(", ")}: a margem de contribuição fica vazia.`,
        );
      if (m.missingCost) notes.push("Há vacina vendida sem custo conhecido: o custo dela entra como zero no CMV.");
      notes.push(
        "Tributos, comissões e outros custos são estimativas pelas alíquotas cadastradas; a taxa do cartão é a real dos títulos.",
      );
      const distinct = new Set(
        entities.map((e) => {
          const p = params.get(e.legalEntityId);
          return p
            ? `${p.raw.taxPct}|${p.raw.commissionPct}|${p.raw.otherVariablePct}|${String(p.target)}|${String(p.minimum)}`
            : "x";
        }),
      );
      const shared = distinct.size === 1 && !distinct.has("x") ? params.get(entities[0]!.legalEntityId)! : null;
      if (!shared && entities.length > 1 && missing.length === 0)
        notes.push("As unidades são de CNPJs com parâmetros diferentes: a margem potencial aparece por unidade.");
      const rows = [...m.vaccines.values()]
        .filter((v) => v.vaccineName !== "" && (v.usable > 0 || v.realized.doses > 0))
        .map((v) => rowOf(v, shared))
        .sort(
          (a, b) =>
            Number(b.realized.revenue) - Number(a.realized.revenue) ||
            a.vaccineName.localeCompare(b.vaccineName, "pt-BR"),
        );
      const total = newAcc();
      for (const v of m.vaccines.values()) addAcc(total, v.realized);
      const acquirers = getCommerceStore(session).acquirers.filter((a) => a.status === "active");
      return C.StockProfitabilitySchema.parse({
        units: scope.units.map((u) => ({ id: u.id, name: u.name })),
        consolidated: scope.consolidated,
        periodDays: scope.periodDays,
        from: scope.from,
        to: scope.to,
        settings,
        cardFeeRules: acquirers.flatMap((a) =>
          a.feeRules
            .filter((r) => r.validFrom <= now())
            .map((r) => ({
              acquirerId: a.id,
              acquirerName: a.name,
              mode: r.mode,
              installmentsFrom: r.installmentsFrom,
              installmentsTo: r.installmentsTo,
              feePct: r.feePercent,
            })),
        ),
        summary: realizedOf(total),
        rows,
        byUnit: [...m.breakdown.unit.entries()].map(([id, a]) => breakdownOf(id, unitById(id)?.name ?? "", a)),
        byPaymentMethod: [...m.breakdown.method.entries()].map(([method, a]) => ({
          ...breakdownOf(
            method,
            method === "unpaid" ? "Sem pagamento" : C.PAYMENT_METHOD_LABELS[method as C.PaymentMethod],
            a,
          ),
          method,
        })),
        byChannel: [],
        byMonth: [...m.breakdown.month.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, a]) => breakdownOf(k, k, a)),
        byManufacturer: [...m.manufacturer.entries()].map(([k, a]) => breakdownOf(k, k, a)),
        notes,
      });
    },

    async abc(query) {
      await authorize(session, "stock.read");
      const q = parse(C.StockAbcQuerySchema, query);
      const isMoney = C.ABC_MONEY_CRITERIA.includes(q.criterion);
      const scope = scopeOf(q.unitId, q.periodDays, isMoney);
      const params = new Map<string, Params>();
      if (q.criterion === "contribution") {
        for (const e of entitiesOf(scope.units)) {
          const p = paramsOf(state().margins.get(e.legalEntityId));
          if (!p) fail("validation_failed", "criterion");
          params.set(e.legalEntityId, p);
        }
      }
      const m = metrics(scope, params);
      const list = [...m.vaccines.values()].filter((v) => v.vaccineName !== "");
      const valueOf = (v: VaccineMetrics): bigint => {
        const r = v.realized;
        switch (q.criterion) {
          case "revenue":
            return r.revenue;
          case "quantity":
            return BigInt(r.doses);
          case "contribution":
            return r.revenue - r.cmv - r.fees - r.taxes - r.commissions - r.other;
          case "capital":
            return v.capitalCents;
          case "stock_value":
            return v.stockSaleCents;
          case "applied":
            return BigInt(v.applied);
        }
      };
      const values = list.map(valueOf);
      const keep = values.map((x, i) => ({ x, i })).filter(({ x }) => x !== 0n);
      const ranked = C.abcOf(keep.map(({ x }) => Number(x)));
      const rows = keep
        .map(({ x, i }, k) => ({
          vaccineId: list[i]!.vaccineId,
          vaccineName: list[i]!.vaccineName,
          value: isMoney ? signed(x) : x.toString(),
          ...ranked[k]!,
        }))
        .sort((a, b) => a.rank - b.rank);
      const total = keep.reduce((s, { x }) => s + (x > 0n ? x : 0n), 0n);
      return C.StockAbcSchema.parse({
        units: scope.units.map((u) => ({ id: u.id, name: u.name })),
        consolidated: scope.consolidated,
        periodDays: scope.periodDays,
        from: scope.from,
        to: scope.to,
        criterion: q.criterion,
        money: isMoney,
        total: isMoney ? signed(total) : total.toString(),
        classes: (["A", "B", "C"] as const).map((c) => ({
          abcClass: c,
          count: rows.filter((r) => r.abcClass === c).length,
          share: round1(rows.filter((r) => r.abcClass === c).reduce((s, r) => s + r.share, 0)),
        })),
        rows,
      });
    },
  };
}
