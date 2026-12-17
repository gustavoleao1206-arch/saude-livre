import { mockLotCosts } from "./stock-lot-cost";
import { mockPendingCostShares } from "./stock-center";
import { createStockIntelligenceMock } from "./stock-intelligence";
import * as C from "@sl/contracts";
import type { StockData } from "@/features/stock/data";
import { authorize, fail, now, parse, type SuppliesStore } from "./store";
import { balances, dateInUnit, hasAt, type StockState } from "./stock-state";

/*
 * Gráficos gerenciais e assistente sem IA do estoque (ADR-0045 etapa 5, seções 44 e 45; contratos 0.55.0), com as
 * regras da API (`StockInsightsService`) sobre a massa fictícia.
 *
 * Diferenças da API, só da massa fictícia:
 * - a saída média é a das aplicações dos últimos 90 dias ÷ 90 (a API divide pelos dias de histórico, até 90), sem
 *   agendados nem pacotes (comprometido zero);
 * - a compra estimada é a saída prevista mais o mínimo, menos o disponível (sem pedidos, chegadas nem transferências);
 * - não há vendas, margens nem sugestões de transferência na massa: essas séries e respostas ficam vazias;
 * - o limite de "sem movimento" e de "aumento de custo" é o padrão do catálogo (a API usa a regra da rede);
 * - a perda por vencimento olha cada lote sozinho (a API segue o FEFO entre os lotes da vacina).
 */

type InsightOps = "insights" | "assistantAnswer";
const DAY = 86_400_000;
const brDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const plural = (n: number, one: string, many: string) => `${n.toLocaleString("pt-BR")} ${n === 1 ? one : many}`;
const pad = (n: number) => String(n).padStart(2, "0");
const money = (cents: number) => {
  const c = Math.round(cents);
  return `${String(Math.floor(c / 100))}.${pad(c % 100)}`;
};
const unitPrice = (ticks: number) => {
  const t = Math.round(ticks);
  return `${String(Math.floor(t / 10_000))}.${String(t % 10_000).padStart(4, "0")}`;
};
const reais = (cents: number) =>
  `R$ ${(cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const addDays = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T12:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const col = (key: string, label: string, type: C.StockScheduledReportColumn["type"], cost = false) => ({
  key,
  label,
  type,
  cost,
});

export function createStockInsightsMock(
  session: C.SessionContext,
  db: StockState,
  supplies: SuppliesStore,
): Pick<StockData, InsightOps> {
  const unitName = (id: string) => session.units.find((u) => u.id === id)?.name ?? "Outra unidade";

  function scope(unitId: string | undefined, permission: "stock.read" | "stock.costs.read") {
    const units = session.units
      .filter((u) => hasAt(session, u.id, "stock.read") && hasAt(session, u.id, permission))
      .filter((u) => !unitId || u.id === unitId);
    if (unitId && units.length === 0) {
      if (permission === "stock.costs.read" && session.units.some((u) => u.id === unitId)) fail("access.forbidden");
      fail("validation_failed", "unitId");
    }
    if (units.length === 0) fail("access.forbidden");
    return units;
  }
  const lotCosts = () => new Map([...mockLotCosts(db)].map(([id, ticks]) => [id, Number(ticks) / 100]));
  /** Saída média por dia (aplicações dos últimos 90 dias ÷ 90), por unidade e vacina. */
  function dailyAverage(unitId: string, vaccineId: string) {
    const since = Date.parse(now()) - 90 * DAY;
    const out = db.movements
      .filter(
        (m) =>
          m.unitId === unitId &&
          m.lot.product.vaccineId === vaccineId &&
          (m.kind === "consume" || m.kind === "application_reversal") &&
          Date.parse(m.recorded.at) >= since,
      )
      .reduce((s, m) => s - m.onHandDelta, 0);
    return Math.round((Math.max(0, out) / 90) * 100) / 100;
  }
  /** Um plano simples por unidade e vacina com saldo ou mínimo. */
  function plans(units: C.SessionUnit[], days: number) {
    const out: {
      unitId: string;
      vaccineId: string;
      vaccineName: string;
      daily: number;
      demand: number;
      available: number;
      minimum: number;
      maximum: number | null;
      need: number;
    }[] = [];
    for (const u of units) {
      const bs = balances(db, session, u.id).filter((b) => !b.expired);
      const mins = db.minimums[u.id] ?? [];
      const vaccineIds = new Set([...bs.map((b) => b.lot.product.vaccineId), ...mins.map((m) => m.vaccineId)]);
      for (const vaccineId of vaccineIds) {
        const vb = bs.filter((b) => b.lot.product.vaccineId === vaccineId);
        const m = mins.find((x) => x.vaccineId === vaccineId);
        const daily = dailyAverage(u.id, vaccineId);
        const demand = C.demandOf(daily, days, 0);
        const available = vb.reduce((s, b) => s + b.available, 0);
        const minimum = m?.minDoses ?? 0;
        out.push({
          unitId: u.id,
          vaccineId,
          vaccineName:
            vb[0]?.lot.product.vaccineName ?? supplies.vaccines.find((v) => v.id === vaccineId)?.name ?? "Vacina",
          daily,
          demand,
          available,
          minimum,
          maximum: m?.maxDoses ?? null,
          need: Math.max(0, demand + minimum - available),
        });
      }
    }
    return out;
  }

  return {
    insights: async (query) => {
      await authorize(session, "stock.read");
      const q = parse(C.StockInsightsQuerySchema, query);
      const units = scope(q.unitId, "stock.read");
      const ids = new Set(units.map((u) => u.id));
      const today = dateInUnit(session, now(), units[0]!.id);
      const months = Number(q.months);
      const y = Number(today.slice(0, 4));
      const m0 = Number(today.slice(5, 7));
      const monthKeys = Array.from({ length: months }, (_, i) =>
        new Date(Date.UTC(y, m0 - months + i, 1)).toISOString().slice(0, 7),
      );
      const vaccine = q.vaccineId ? supplies.vaccines.find((v) => v.id === q.vaccineId) : null;
      if (q.vaccineId && !vaccine) fail("validation_failed", "vaccineId");
      const financial = units.every((u) => hasAt(session, u.id, "stock.costs.read"));
      const moves = db.movements.filter(
        (mv) => ids.has(mv.unitId) && (!q.vaccineId || mv.lot.product.vaccineId === q.vaccineId),
      );
      const monthOf = (at: string, unitId: string) => dateInUnit(session, at, unitId).slice(0, 7);
      const costs = mockLotCosts(db);
      const origins = new Map(
        db.pendingItems
          .filter((i) => ids.has(i.unitId) && (!q.vaccineId || i.vaccineId === q.vaccineId))
          .map((i) => [i.id, i]),
      );
      for (const item of origins.values())
        if (item.unitCostPerDose !== null) costs.set(item.id, C.unitPriceToTicks(item.unitCostPerDose));
      const pending = db.pendingMovements.flatMap((m) => {
        const item = origins.get(m.itemId);
        return item ? [{ ...m, unitId: item.unitId, onHandDelta: m.dosesDelta }] : [];
      });
      const regularizations = new Set(pending.filter((m) => m.kind === "completion").map((m) => m.requestId));
      const physical = [
        ...moves.filter((mv) => !mv.requestId || !regularizations.has(mv.requestId)),
        ...pending.filter((m) => m.kind !== "completion"),
      ];
      const flows = monthKeys.map((month) => {
        const ms = physical.filter((mv) => mv.onHandDelta !== 0 && monthOf(mv.recorded.at, mv.unitId) === month);
        const byKind: Record<string, number> = {};
        for (const mv of ms) byKind[mv.kind] = (byKind[mv.kind] ?? 0) + mv.onHandDelta;
        for (const k of Object.keys(byKind)) if (byKind[k] === 0) delete byKind[k];
        return {
          month,
          entries: ms.filter((mv) => mv.onHandDelta > 0).reduce((s, mv) => s + mv.onHandDelta, 0),
          outflows: ms.filter((mv) => mv.onHandDelta < 0).reduce((s, mv) => s - mv.onHandDelta, 0),
          byKind,
        };
      });
      const stock = monthKeys.map((month) => {
        const share = mockPendingCostShares();
        const perLot = new Map<string, number>();
        for (const mv of moves.filter((mv) => monthOf(mv.recorded.at, mv.unitId) <= month))
          perLot.set(mv.lot.id, (perLot.get(mv.lot.id) ?? 0) + mv.onHandDelta);
        for (const m of pending.filter((m) => monthOf(m.recorded.at, m.unitId) <= month))
          perLot.set(m.itemId, (perLot.get(m.itemId) ?? 0) + m.onHandDelta);
        let doses = 0;
        let costed = 0;
        let ticks = 0n;
        let cents = 0n;
        for (const [lotId, n] of perLot) {
          if (n <= 0) continue;
          doses += n;
          const c = costs.get(lotId);
          if (c === null || c === undefined) continue;
          costed += n;
          ticks += c * BigInt(n);
          const origin = origins.get(lotId);
          cents += origin ? share(`${origin.unitId}:${origin.vaccineId}`, c * BigInt(n)) : (c * BigInt(n) + 50n) / 100n;
        }
        return {
          month,
          doses,
          value: financial && (doses === 0 || costed > 0) ? C.centsToMoney(cents) : null,
          averageCost:
            financial && costed > 0 ? C.ticksToUnitPrice((ticks + BigInt(costed) / 2n) / BigInt(costed)) : null,
          dosesWithoutCost: financial ? doses - costed : 0,
        };
      });
      const acquisition = monthKeys.map((month) => {
        const items = db.receipts
          .filter((r) => !r.reversed && ids.has(r.unitId) && monthOf(r.received.at, r.unitId) === month)
          .flatMap((r) => r.items.map((i) => ({ r, i })))
          .filter(
            ({ i }) => !i.isBonus && (!q.vaccineId || i.lots.some((l) => l.lot.product.vaccineId === q.vaccineId)),
          );
        const doses = items.reduce((s, x) => s + x.i.doses, 0);
        const cents = items.reduce((s, x) => s + Number(x.i.acquisitionCost) * 100, 0);
        return {
          month,
          receipts: new Set(items.map((x) => x.r.id)).size,
          doses,
          averageCostPerDose: financial && doses > 0 ? unitPrice((cents / doses) * 100) : null,
        };
      });
      const salesUnits = units.filter((u) => hasAt(session, u.id, "sales.read"));
      const forecastRows = new Map<string, C.StockInsightForecastRow>();
      for (const p of plans(units, C.STOCK_INSIGHT_FORECAST_DAYS).filter(
        (p) => !q.vaccineId || p.vaccineId === q.vaccineId,
      )) {
        const f = forecastRows.get(p.vaccineId) ?? {
          vaccineId: p.vaccineId,
          vaccineName: p.vaccineName,
          dailyAverage: 0,
          committed: 0,
          demand: 0,
          usable: 0,
          purchaseNeed: 0,
          history: "none" as const,
        };
        f.dailyAverage = Math.round((f.dailyAverage + p.daily) * 100) / 100;
        f.demand += p.demand;
        f.usable += p.available;
        f.purchaseNeed += p.need;
        if (p.daily > 0) f.history = "ok";
        forecastRows.set(p.vaccineId, f);
      }
      const notes: string[] = [];
      if (!financial)
        notes.push("Valores de custo só aparecem para quem vê os custos de todas as unidades da consulta.");
      if (units.length > 1)
        notes.push("Com mais de uma unidade, as transferências entre elas aparecem nas entradas e nas saídas.");
      if (stock.some((s) => s.dosesWithoutCost > 0))
        notes.push("Lotes sem custo (sem nota nem custo no saldo inicial) ficam fora do valor e do custo médio.");
      if (salesUnits.length === 0) notes.push("As vendas aparecem só para quem vê as vendas da unidade.");
      return C.StockInsightsSchema.parse({
        units: units.map((u) => ({ id: u.id, name: u.name })),
        consolidated: units.length > 1,
        months,
        from: `${monthKeys[0]!}-01`,
        to: today,
        monthKeys,
        vaccine: vaccine ? { id: vaccine.id, name: vaccine.name } : null,
        financial,
        flows,
        stock,
        acquisition,
        sales: {
          available: salesUnits.length > 0,
          rows:
            salesUnits.length > 0
              ? monthKeys.map((month) => ({ month, doses: 0, singleDoses: 0, packageDoses: 0 }))
              : [],
        },
        forecast: {
          horizonDays: C.STOCK_INSIGHT_FORECAST_DAYS,
          method: C.STOCK_INSIGHT_FORECAST_METHOD,
          rows: [...forecastRows.values()]
            .filter((f) => f.dailyAverage > 0 || f.usable > 0 || f.purchaseNeed > 0)
            .sort((a, b) => b.purchaseNeed - a.purchaseNeed || a.vaccineName.localeCompare(b.vaccineName, "pt-BR")),
        },
        notes,
      });
    },

    assistantAnswer: async (question, query) => {
      await authorize(session, "stock.read");
      const qn = parse(C.StockAssistantQuestionSchema, question);
      const q = parse(C.StockAssistantQuerySchema, query);
      const def = C.STOCK_ASSISTANT_CATALOG[qn];
      const units = scope(q.unitId, def.costs ? "stock.costs.read" : "stock.read");
      const today = dateInUnit(session, now(), units[0]!.id);
      const costs = lotCosts();
      const from90 = addDays(today, -90);
      const planPeriod = (days: number) => ({
        from: from90,
        to: addDays(today, days),
        label: `Saída média dos últimos 90 dias; previsão até ${brDate(addDays(today, days))}`,
      });
      const estimate =
        "Estimativa, não número certo: saída média por dia das aplicações (menos estornos) dos últimos 90 dias × os dias do horizonte.";
      let built: {
        answer: string;
        method: string;
        period: C.StockAssistantAnswer["period"];
        columns: C.StockScheduledReportColumn[];
        rows: Record<string, string | number | null>[];
        notes?: string[];
      };
      const lotRows = units.flatMap((u) => balances(db, session, u.id).filter((b) => b.onHand > 0 && !b.expired));
      switch (qn) {
        case "buy_this_week": {
          const list = plans(units, 7).filter((p) => p.need > 0);
          const total = list.reduce((s, p) => s + p.need, 0);
          built = {
            answer: list.length
              ? `Pela conta da sugestão de compra, ${plural(list.length, "vacina precisa", "vacinas precisam")} de compra para os próximos 7 dias: ${plural(total, "dose", "doses")} ao todo (estimativa).`
              : "Pela conta da sugestão de compra, nenhuma vacina precisa ser comprada para os próximos 7 dias.",
            method: `${estimate} Compra = saída prevista + mínimo − disponível.`,
            period: planPeriod(7),
            columns: [
              col("vaccine", "Vacina", "text"),
              col("unit", "Unidade", "text"),
              col("need", "Comprar (doses, estimativa)", "integer"),
              col("minimum", "Mínimo", "integer"),
            ],
            rows: list.map((p) => ({
              vaccine: p.vaccineName,
              unit: unitName(p.unitId),
              need: p.need,
              minimum: p.minimum,
            })),
            notes: ["A compra é sempre feita por uma pessoa, na sugestão de compra."],
          };
          break;
        }
        case "rupture_7d": {
          const list = plans(units, 30).filter(
            (p) => (p.daily > 0 && p.available / p.daily <= 7) || (p.available === 0 && p.minimum > 0),
          );
          built = {
            answer: list.length
              ? `${plural(list.length, "vacina pode", "vacinas podem")} faltar nos próximos 7 dias (estimativa), contando as já zeradas.`
              : "Pela saída média e pelas doses comprometidas, nenhuma vacina deve faltar nos próximos 7 dias (estimativa).",
            method: estimate,
            period: planPeriod(7),
            columns: [
              col("vaccine", "Vacina", "text"),
              col("unit", "Unidade", "text"),
              col("usable", "Utilizáveis", "integer"),
            ],
            rows: list.map((p) => ({ vaccine: p.vaccineName, unit: unitName(p.unitId), usable: p.available })),
          };
          break;
        }
        case "excess_stock": {
          const list = plans(units, 30).filter((p) => p.maximum !== null && p.available > p.maximum);
          built = {
            answer: list.length
              ? `${plural(list.length, "vacina está", "vacinas estão")} acima do máximo ou com sobra para os próximos 30 dias (estimativa).`
              : "Nenhuma vacina está acima do máximo ou com sobra para os próximos 30 dias.",
            method: estimate,
            period: planPeriod(30),
            columns: [
              col("vaccine", "Vacina", "text"),
              col("unit", "Unidade", "text"),
              col("usable", "Utilizáveis", "integer"),
              col("maximum", "Máximo", "integer"),
            ],
            rows: list.map((p) => ({
              vaccine: p.vaccineName,
              unit: unitName(p.unitId),
              usable: p.available,
              maximum: p.maximum,
            })),
          };
          break;
        }
        case "stock_investment": {
          // Como a API: o físico inteiro (inclui reservadas, bloqueadas e vencidas não descartadas), por vacina e unidade.
          const groups = new Map<
            string,
            { vaccine: string; unit: string; doses: number; cents: number; noCost: number }
          >();
          for (const b of units.flatMap((u) => balances(db, session, u.id).filter((x) => x.onHand > 0))) {
            const key = `${b.unitId}:${b.lot.product.vaccineId}`;
            const g = groups.get(key) ?? {
              vaccine: b.lot.product.vaccineName,
              unit: unitName(b.unitId),
              doses: 0,
              cents: 0,
              noCost: 0,
            };
            const c = costs.get(b.lot.id);
            g.doses += b.onHand;
            if (c == null) g.noCost += b.onHand;
            else g.cents += Math.round(c * b.onHand);
            groups.set(key, g);
          }
          const allowed = new Set(units.map((u) => u.id));
          const share = mockPendingCostShares();
          for (const item of db.pendingItems.filter((i) => i.dosesRemaining > 0 && allowed.has(i.unitId))) {
            const key = `${item.unitId}:${item.vaccineId}`;
            const g = groups.get(key) ?? {
              vaccine: item.vaccineName,
              unit: unitName(item.unitId),
              doses: 0,
              cents: 0,
              noCost: 0,
            };
            g.doses += item.dosesRemaining;
            if (item.unitCostPerDose === null) g.noCost += item.dosesRemaining;
            else g.cents += Number(share(key, BigInt(item.dosesRemaining) * C.unitPriceToTicks(item.unitCostPerDose)));
            groups.set(key, g);
          }
          const list = [...groups.values()].sort((a, b) => b.cents - a.cents);
          const total = list.reduce((s, g) => s + g.cents, 0);
          const doses = list.reduce((s, g) => s + g.doses, 0);
          const noCost = list.reduce((s, g) => s + g.noCost, 0);
          built = {
            answer:
              noCost > 0
                ? noCost === doses
                  ? "Todas as doses em estoque ainda estão sem custo informado."
                  : `Investimento parcial de ${reais(total)}. Faltam os custos de ${plural(noCost, "dose", "doses")} das ${plural(doses, "dose", "doses")} no físico.`
                : `Há ${reais(total)} investidos em estoque, em ${plural(doses, "dose", "doses")} no físico.`,
            method:
              "Doses no físico (inclui as reservadas, as bloqueadas e as vencidas ainda não descartadas) × custo por dose do lote: a média dos recebimentos não estornados, ou o custo do saldo inicial.",
            period: { from: today, to: today, label: `Saldo de hoje (${brDate(today)})` },
            columns: [
              col("vaccine", "Vacina", "text"),
              col("unit", "Unidade", "text"),
              col("doses", "Doses no físico", "integer"),
              col("value", "Valor de custo", "money", true),
            ],
            rows: list.map((g) => ({
              vaccine: g.vaccine,
              unit: g.unit,
              doses: g.doses,
              value: g.noCost === g.doses ? null : money(g.cents),
            })),
            notes: noCost > 0 ? [`${plural(noCost, "dose", "doses")} de lotes sem custo ficaram fora do valor.`] : [],
          };
          break;
        }
        case "near_expiry":
        case "expiry_loss_30d": {
          const list = lotRows
            .filter((b) => b.daysToExpiry <= 30)
            .sort((a, b) => a.lot.expiresOn.localeCompare(b.lot.expiresOn));
          const doses = list.reduce((s, b) => s + b.onHand, 0);
          if (qn === "near_expiry") {
            built = {
              answer: list.length
                ? `${plural(list.length, "lote vence", "lotes vencem")} nos próximos 30 dias, com ${plural(doses, "dose", "doses")} no físico.`
                : "Nenhum lote com saldo vence nos próximos 30 dias.",
              method: "Lotes com saldo no físico e validade entre hoje e daqui a 30 dias (no fuso de cada unidade).",
              period: {
                from: today,
                to: addDays(today, 30),
                label: `De ${brDate(today)} a ${brDate(addDays(today, 30))}`,
              },
              columns: [
                col("vaccine", "Vacina", "text"),
                col("lot", "Lote", "text"),
                col("unit", "Unidade", "text"),
                col("expiresOn", "Validade", "date"),
                col("onHand", "Doses no físico", "integer"),
              ],
              rows: list.map((b) => ({
                vaccine: b.lot.product.vaccineName,
                lot: b.lot.lotNumber,
                unit: unitName(b.unitId),
                expiresOn: b.lot.expiresOn,
                onHand: b.onHand,
              })),
            };
          } else {
            // Doses de cada lote que a saída média não usaria antes de vencer (a API ainda segue o FEFO entre os lotes).
            const atRisk = list
              .map((b) => {
                const daily = dailyAverage(b.unitId, b.lot.product.vaccineId);
                const doses = Math.max(0, b.onHand - Math.floor(daily * Math.max(0, b.daysToExpiry)));
                const c = costs.get(b.lot.id);
                return { b, doses, cents: c == null ? null : c * doses };
              })
              .filter((x) => x.doses > 0);
            const atRiskDoses = atRisk.reduce((s, x) => s + x.doses, 0);
            const total = atRisk.reduce((s, x) => s + (x.cents ?? 0), 0);
            const noCost = atRisk.filter((x) => x.cents === null).reduce((s, x) => s + x.doses, 0);
            built = {
              answer: atRisk.length
                ? `Pela saída média, ${plural(atRiskDoses, "dose pode", "doses podem")} vencer sem uso nos próximos 30 dias. ${noCost === atRiskDoses ? "Sem custo informado para estimar o valor." : `Valor estimado${noCost ? " parcial" : ""} de ${reais(total)}.`}`
                : "Pela saída média, nenhuma dose deve vencer sem uso nos próximos 30 dias (estimativa).",
              method:
                "Estimativa, não número certo: as doses de cada lote que não seriam usadas antes de vencer, saindo pelo FEFO no ritmo da saída média dos últimos 90 dias (ou do comprometido, se for maior), × o custo por dose do lote.",
              period: {
                from: today,
                to: addDays(today, 30),
                label: `Lotes que vencem até ${brDate(addDays(today, 30))}; saída média dos últimos 90 dias`,
              },
              columns: [
                col("vaccine", "Vacina", "text"),
                col("lot", "Lote", "text"),
                col("unit", "Unidade", "text"),
                col("expiresOn", "Validade", "date"),
                col("doses", "Doses que podem vencer", "integer"),
                col("value", "Valor de custo", "money", true),
              ],
              rows: atRisk.map((x) => ({
                vaccine: x.b.lot.product.vaccineName,
                lot: x.b.lot.lotNumber,
                unit: unitName(x.b.unitId),
                expiresOn: x.b.lot.expiresOn,
                doses: x.doses,
                value: x.cents === null ? null : money(x.cents),
              })),
              notes: noCost > 0 ? [`${plural(noCost, "dose", "doses")} de lotes sem custo ficaram fora do valor.`] : [],
            };
          }
          break;
        }
        case "top_margin": {
          const data = await createStockIntelligenceMock(session, db, supplies).profitability({
            unitId: q.unitId,
            periodDays: "90",
          });
          const rows = data.rows
            .filter((r) => r.contributionMarginPct !== null)
            .sort((a, b) => b.contributionMarginPct! - a.contributionMarginPct!);
          const best = rows[0];
          built = {
            answer: best
              ? `A maior margem de contribuição é de ${best.vaccineName}, com ${best.contributionMarginPct!.toLocaleString("pt-BR")}%.`
              : "Nenhuma vacina tem margem de contribuição calculada. Confira o preço, o custo e os tributos.",
            method:
              "A margem de contribuição considera o preço vigente, o custo médio e as despesas variáveis cadastradas no CNPJ.",
            period: { from: data.from, to: data.to, label: "Últimos 90 dias" },
            columns: [col("vaccine", "Vacina", "text"), col("margin", "Margem de contribuição", "percent", true)],
            rows: rows.map((r) => ({ vaccine: r.vaccineName, margin: r.contributionMarginPct })),
            notes: data.notes,
          };
          break;
        }
        case "transfer_options": {
          const list =
            units.length < 2
              ? []
              : (await createStockIntelligenceMock(session, db, supplies).transferSuggestions({})).items;
          built = {
            answer:
              units.length < 2
                ? "Selecione todas as unidades para comparar as sobras e faltas."
                : list.length
                  ? `${plural(list.length, "transferência sugerida", "transferências sugeridas")} para conferência.`
                  : "Nenhuma unidade tem sobra para a falta de outra.",
            method: "Estimativa em 30 dias pela demanda e pelo mínimo de cada unidade. Lotes em ordem de validade.",
            period: planPeriod(30),
            columns: [
              col("vaccine", "Vacina", "text"),
              col("from", "Origem", "text"),
              col("to", "Destino", "text"),
              col("doses", "Doses", "integer"),
            ],
            rows: list.map((r) => ({
              vaccine: r.vaccineName,
              from: r.from.unitName,
              to: r.to.unitName,
              doses: r.doses,
            })),
          };
          break;
        }
        case "idle_over_60d":
        case "no_movement": {
          // A regra da API (`noMovementRows`): por unidade e vacina com saldo, a última saída (ou o primeiro movimento).
          const limit = qn === "idle_over_60d" ? 61 : (C.STOCK_ALERT_RULE_CATALOG.no_movement.threshold?.default ?? 60);
          const groups = new Map<string, { unitId: string; vaccine: string; vaccineId: string; onHand: number }>();
          for (const b of units.flatMap((u) => balances(db, session, u.id).filter((x) => x.onHand > 0))) {
            const key = `${b.unitId}:${b.lot.product.vaccineId}`;
            const g = groups.get(key) ?? {
              unitId: b.unitId,
              vaccine: b.lot.product.vaccineName,
              vaccineId: b.lot.product.vaccineId,
              onHand: 0,
            };
            g.onHand += b.onHand;
            groups.set(key, g);
          }
          const list = [...groups.values()]
            .map((g) => {
              const ms = db.movements.filter(
                (mv) => mv.unitId === g.unitId && mv.lot.product.vaccineId === g.vaccineId,
              );
              const outs = ms.filter((mv) => mv.onHandDelta < 0).map((mv) => Date.parse(mv.recorded.at));
              const reference = outs.length
                ? Math.max(...outs)
                : Math.min(...ms.map((mv) => Date.parse(mv.recorded.at)));
              return { ...g, idleDays: Math.floor((Date.parse(now()) - reference) / DAY) };
            })
            .filter((g) => g.idleDays >= limit)
            .sort((a, b) => b.idleDays - a.idleDays);
          built = {
            answer: list.length
              ? `${plural(list.length, "vacina com saldo está", "vacinas com saldo estão")} sem saída há ${String(limit)} dias ou mais.`
              : `Nenhuma vacina com saldo está sem saída há ${String(limit)} dias ou mais.`,
            method:
              qn === "idle_over_60d"
                ? "Por unidade, doses físicas em lote sem saída há mais de 60 dias completos. Conta desde a última saída ou a primeira movimentação."
                : `Vacinas com saldo e sem nenhum movimento que tire do físico há pelo menos ${String(limit)} dias (o limite da regra do alerta).`,
            period: { from: addDays(today, -limit), to: today, label: `Sem saída nos últimos ${String(limit)} dias` },
            columns: [
              col("vaccine", "Vacina", "text"),
              col("unit", "Unidade", "text"),
              col("onHand", "Doses no físico", "integer"),
              col("idleDays", "Dias sem saída", "integer"),
            ],
            rows: list.map((g) => ({
              vaccine: g.vaccine,
              unit: unitName(g.unitId),
              onHand: g.onHand,
              idleDays: g.idleDays,
            })),
          };
          break;
        }
        default: {
          // Sem vendas, margens, pacotes, transferências sugeridas nem histórico de compras suficiente na massa.
          built = {
            answer: "A massa fictícia não tem dados para esta pergunta.",
            method: def.source,
            period: { from: from90, to: today, label: "Últimos 90 dias" },
            columns: [col("item", "Item", "text")],
            rows: [],
          };
        }
      }
      return C.StockAssistantAnswerSchema.parse({
        question: qn,
        label: def.label,
        answer: built.answer,
        source: def.source,
        method: built.method,
        period: built.period,
        units: units.map((u) => ({ id: u.id, name: u.name })),
        generatedAt: now(),
        href: def.href,
        columns: built.columns,
        rows: built.rows.slice(0, C.STOCK_ASSISTANT_MAX_ROWS),
        truncated: built.rows.length > C.STOCK_ASSISTANT_MAX_ROWS,
        notes: built.notes ?? [],
      });
    },
  };
}
