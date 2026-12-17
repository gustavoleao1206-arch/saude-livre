import * as C from "@sl/contracts";
import type { StockData } from "@/features/stock/data";
import { authorize, fail, now, parse, type SuppliesStore } from "./store";
import { balances, dateInUnit, hasAt, stamp, stockId, type StockState } from "./stock-state";

/*
 * Inteligência gerencial do estoque (ADR-0045 etapa 5; contratos 0.55.0), com as regras da API
 * (`StockManagementService`, `StockAuditHistoryService`): regras dos alertas, rotinas com execução e reprocessamento,
 * resumo do dia, relatórios programados e o histórico das movimentações.
 *
 * Diferenças da API, só da massa fictícia:
 * - não há agendador: as rotinas rodam só pelo "Reprocessar" (a API roda sozinha a cada 15 minutos);
 * - o período é o do relógio fictício no fuso da unidade ativa;
 * - as rotinas contam o que a massa tem (vencimento, mínimo, zerado, máximo, reservas, transferências e a
 *   integridade); a previsão de ruptura e as sugestões de compra e transferência ficam zeradas;
 * - rentabilidade sem vendas na massa (linhas vazias); custo do lote = média dos recebimentos não estornados;
 * - não há auditoria nem limite de exportação.
 */

type ManagementOps =
  | "alertRules"
  | "updateAlertRule"
  | "routines"
  | "routineRuns"
  | "runRoutine"
  | "dailySummary"
  | "scheduledReports"
  | "scheduledReport"
  | "exportScheduledReport"
  | "auditMovements"
  | "exportAuditMovements";

interface MockRule {
  enabled: boolean;
  priority: C.StockAlertPriority | null;
  threshold: number | null;
  updated: C.PersonStamp;
}
interface MockRun extends Omit<C.StockRoutineRun, "totals" | "units" | "reportId" | "requestedBy"> {
  counts: Record<string, C.StockRoutineCounts> | null;
  requestedBy: string | null;
}
interface MockReport {
  id: string;
  kind: C.StockScheduledReportKind;
  periodKey: string;
  periodFrom: string;
  periodTo: string;
  generatedAt: string;
  runId: string;
  rows: { unitId: string; cells: Record<string, string | number | null> }[];
  notes: string[];
}
interface ManagementState {
  rules: Map<C.StockAlertKind, MockRule>;
  runs: MockRun[];
  reports: MockReport[];
}

const states = new WeakMap<StockState, ManagementState>();
const stateOf = (db: StockState) => {
  let s = states.get(db);
  if (!s) states.set(db, (s = { rules: new Map(), runs: [], reports: [] }));
  return s;
};

/**
 * A prioridade e o "ligado" pela regra da rede (como `alertPriorityOf` da API). A prioridade do exemplo segue a
 * gravidade; a escolhida pelo gestor vale quando o alerta não subiu para crítico por conta própria (na API: quando a
 * calculada é a padrão do tipo).
 */
export function applyAlertRules(db: StockState, items: C.StockAlert[]): C.StockAlert[] {
  const rules = stateOf(db).rules;
  const rank: Record<C.StockAlertPriority, number> = { critical: 0, high: 1, medium: 2, info: 3 };
  return items
    .filter((a) => {
      const def = C.STOCK_ALERT_RULE_CATALOG[a.kind];
      return def.locked || def.notificationRoutine !== null || (rules.get(a.kind)?.enabled ?? true);
    })
    .map((a) => {
      const def = C.STOCK_ALERT_RULE_CATALOG[a.kind];
      const custom = def.locked ? null : (rules.get(a.kind)?.priority ?? null);
      const escalated = a.priority === "critical" && def.defaultPriority !== "critical";
      return custom && !escalated ? { ...a, priority: custom, severity: C.stockAlertSeverityOf(custom) } : a;
    })
    .sort((x, y) => rank[x.priority] - rank[y.priority] || (x.dueOn ?? "9").localeCompare(y.dueOn ?? "9"));
}

const pad = (n: number) => String(n).padStart(2, "0");
const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
function localNow(timezone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(now()))
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}
function periodOf(routine: C.StockRoutine, timezone: string) {
  const local = localNow(timezone);
  const afterStart = local.hour >= C.STOCK_ROUTINE_START_HOUR;
  const cadence = C.STOCK_ROUTINE_CATALOG[routine].cadence;
  if (cadence === "daily") return { key: local.date, from: local.date, to: local.date, due: afterStart };
  if (cadence === "weekly") {
    const dow = (new Date(`${local.date}T00:00:00Z`).getUTCDay() + 6) % 7;
    const monday = addDays(local.date, -dow);
    const thursday = addDays(monday, 3);
    const year = Number(thursday.slice(0, 4));
    const week = Math.floor((Date.parse(thursday) - Date.parse(`${String(year)}-01-01`)) / (7 * 86_400_000)) + 1;
    return {
      key: `${String(year)}-W${pad(week)}`,
      from: monday,
      to: addDays(monday, 6),
      due: local.date > monday || afterStart,
    };
  }
  const [y, m] = local.date.split("-").map(Number) as [number, number];
  const py = m === 1 ? y - 1 : y,
    pm = m === 1 ? 12 : m - 1;
  return {
    key: `${String(py)}-${pad(pm)}`,
    from: `${String(py)}-${pad(pm)}-01`,
    to: addDays(`${String(y)}-${pad(m)}-01`, -1),
    due: local.date.slice(8, 10) !== "01" || afterStart,
  };
}

const COLUMNS: Record<C.StockScheduledReportKind, C.StockScheduledReportColumn[]> = {
  weekly_stock: [
    { key: "unit", label: "Unidade", type: "text", cost: false },
    { key: "vaccine", label: "Vacina", type: "text", cost: false },
    { key: "onHand", label: "Físico", type: "integer", cost: false },
    { key: "reserved", label: "Reservado", type: "integer", cost: false },
    { key: "blocked", label: "Bloqueado", type: "integer", cost: false },
    { key: "available", label: "Disponível", type: "integer", cost: false },
    { key: "expiring30", label: "Vence em 30 dias", type: "integer", cost: false },
    { key: "expired", label: "Vencido com saldo", type: "integer", cost: false },
    { key: "minimum", label: "Mínimo", type: "integer", cost: false },
    { key: "maximum", label: "Máximo", type: "integer", cost: false },
    { key: "ruptureOn", label: "Pode faltar em", type: "date", cost: false },
    { key: "status", label: "Situação", type: "text", cost: false },
    { key: "stockValue", label: "Valor em estoque (custo)", type: "money", cost: true },
  ],
  monthly_losses: [
    { key: "unit", label: "Unidade", type: "text", cost: false },
    { key: "vaccine", label: "Vacina", type: "text", cost: false },
    { key: "reason", label: "Motivo", type: "text", cost: false },
    { key: "doses", label: "Doses", type: "integer", cost: false },
    { key: "value", label: "Valor (custo)", type: "money", cost: true },
  ],
  monthly_profitability: [
    { key: "unit", label: "Unidade", type: "text", cost: false },
    { key: "vaccine", label: "Vacina", type: "text", cost: false },
    { key: "doses", label: "Doses vendidas", type: "integer", cost: false },
    { key: "revenue", label: "Receita", type: "money", cost: true },
    { key: "cmv", label: "Custo das doses", type: "money", cost: true },
    { key: "grossProfit", label: "Lucro bruto", type: "money", cost: true },
    { key: "grossMarginPct", label: "Margem bruta (%)", type: "percent", cost: true },
    { key: "contributionMarginPct", label: "Margem de contribuição (%)", type: "percent", cost: true },
  ],
  monthly_suppliers: [
    { key: "unit", label: "Unidade", type: "text", cost: false },
    { key: "supplier", label: "Fornecedor", type: "text", cost: false },
    { key: "vaccine", label: "Vacina", type: "text", cost: false },
    { key: "receipts", label: "Notas", type: "integer", cost: false },
    { key: "doses", label: "Doses", type: "integer", cost: false },
    { key: "total", label: "Custo de aquisição", type: "money", cost: true },
    { key: "perDose", label: "Custo por dose", type: "money", cost: true },
  ],
};
const SUMMED = new Set(["onHand", "reserved", "blocked", "available", "expiring30", "expired", "stockValue", "doses"]);
const SUMMED_MONEY = new Set(["stockValue", "value", "revenue", "cmv", "grossProfit", "total"]);
const REPORT_OF: Partial<Record<C.StockRoutine, C.StockScheduledReportKind>> = {
  weekly_stock_report: "weekly_stock",
  monthly_losses_report: "monthly_losses",
  monthly_profitability_report: "monthly_profitability",
  monthly_suppliers_report: "monthly_suppliers",
};
const money = (cents: number) =>
  `${cents < 0 ? "-" : ""}${String(Math.floor(Math.abs(cents) / 100))}.${pad(Math.abs(cents) % 100)}`;

export function createStockManagementMock(
  session: C.SessionContext,
  db: StockState,
  supplies: SuppliesStore,
): Pick<StockData, ManagementOps> {
  const read = () => authorize(session, "stock.read");
  const state = stateOf(db);
  const unitName = (id: string) => session.units.find((u) => u.id === id)?.name ?? "Outra unidade";
  const readable = () => session.units.filter((u) => hasAt(session, u.id, "stock.read"));
  const costUnits = () => session.units.filter((u) => hasAt(session, u.id, "stock.costs.read")).map((u) => u.id);
  const canSeeCosts = () => costUnits().length > 0;
  const manager = () => session.networkPermissions.includes("stock.settings.manage");
  const timezone = () => session.units[0]?.timezone ?? "America/Maceio";

  function ruleView(kind: C.StockAlertKind): C.StockAlertRule {
    const def = C.STOCK_ALERT_RULE_CATALOG[kind];
    const row = state.rules.get(kind);
    const custom = !def.locked && row?.priority ? row.priority : null;
    return C.StockAlertRuleSchema.parse({
      kind,
      label: C.STOCK_ALERT_KIND_LABELS[kind],
      enabled: def.locked || def.notificationRoutine !== null ? true : (row?.enabled ?? true),
      enabledEditable: !def.locked && def.notificationRoutine === null,
      priority: custom ?? def.defaultPriority,
      defaultPriority: def.defaultPriority,
      customPriority: custom !== null,
      threshold: C.stockAlertThresholdOf(kind, row?.threshold),
      thresholdDef: def.threshold ? { ...def.threshold } : null,
      locked: def.locked,
      notificationRoutine: def.notificationRoutine,
      costs: def.costs,
      updatedAt: row?.updated.at ?? null,
      updatedBy: row?.updated.name ?? null,
    });
  }

  /** Custo por dose de cada lote (centavos): média ponderada dos recebimentos não estornados. */
  function lotCosts() {
    const sums = new Map<string, { cents: number; doses: number }>();
    for (const r of db.receipts.filter((r) => !r.reversed))
      for (const i of r.items)
        for (const l of i.lots) {
          const s = sums.get(l.lot.id) ?? { cents: 0, doses: 0 };
          s.cents += Math.round(Number(i.unitCostPerDose) * 100) * l.doses;
          s.doses += l.doses;
          sums.set(l.lot.id, s);
        }
    return new Map([...sums].map(([id, s]) => [id, s.doses ? s.cents / s.doses : null]));
  }

  function countsFor(routine: C.StockRoutine, unitIds: string[]): Record<string, C.StockRoutineCounts> {
    const out: Record<string, C.StockRoutineCounts> = {};
    for (const unitId of unitIds) {
      const c: C.StockRoutineCounts = Object.fromEntries(C.STOCK_ROUTINE_CATALOG[routine].counts.map((k) => [k, 0]));
      const bs = balances(db, session, unitId);
      const add = (key: C.StockRoutineCountKey, n = 1) => (c[key] = (c[key] ?? 0) + n);
      if (routine === "daily_expiry")
        for (const b of bs.filter((b) => b.onHand > 0)) {
          if (b.expired) {
            add("expiredWithBalanceLots");
            add("awaitingDisposalDoses", b.onHand);
          } else {
            if (b.daysToExpiry <= 30) {
              add("expiring30Lots");
              add("expiring30Doses", b.onHand);
            }
            if (b.daysToExpiry <= 60) add("expiring60Doses", b.onHand);
            if (b.daysToExpiry <= 90) add("expiring90Doses", b.onHand);
          }
        }
      if (routine === "daily_critical_stock")
        for (const v of supplies.vaccines) {
          const vb = bs.filter((b) => b.lot.product.vaccineId === v.id);
          const available = vb.reduce((n, b) => n + b.available, 0);
          const m = db.minimums[unitId]?.find((x) => x.vaccineId === v.id);
          const min = m?.minDoses ?? 0;
          if (min > 0 && available === 0) add("outOfStock");
          else if (min > 0 && available < min) add("belowMinimum");
          if (m?.maxDoses != null && available > m.maxDoses) add("aboveMaximum");
        }
      if (routine === "daily_reservations") {
        add("activeReservations", db.reservations.filter((r) => r.unitId === unitId).length);
        add(
          "reservedDoses",
          bs.reduce((n, b) => n + b.reserved, 0),
        );
      }
      if (routine === "daily_integrity") {
        add("expiredFreeLots", bs.filter((b) => b.expired && b.onHand > b.reserved + b.blocked).length);
        // (0.57.0) O cadastro pendente: as doses abertas e os registros cujo razão não fecha com as doses restantes.
        const pending = db.pendingItems.filter((i) => i.unitId === unitId);
        add(
          "pendingRegistrationDoses",
          pending.reduce((n, i) => n + i.dosesRemaining, 0),
        );
        add(
          "pendingLedgerDivergences",
          pending.filter(
            (i) =>
              i.dosesRemaining !==
              db.pendingMovements.filter((m) => m.itemId === i.id).reduce((n, m) => n + m.dosesDelta, 0),
          ).length,
        );
      }
      out[unitId] = c;
    }
    return out;
  }

  function reportRows(kind: C.StockScheduledReportKind, from: string, to: string, unitIds: string[]) {
    const costs = lotCosts();
    const rows: MockReport["rows"] = [];
    if (kind === "weekly_stock")
      for (const unitId of unitIds)
        for (const v of supplies.vaccines) {
          const vb = balances(db, session, unitId).filter((b) => b.lot.product.vaccineId === v.id);
          const m = db.minimums[unitId]?.find((x) => x.vaccineId === v.id);
          const min = m?.minDoses ?? 0;
          if (!vb.some((b) => b.onHand || b.reserved || b.blocked) && !min) continue;
          const sum = (f: (b: (typeof vb)[number]) => number) => vb.reduce((n, b) => n + f(b), 0);
          const available = sum((b) => b.available);
          const expired = sum((b) => (b.expired ? b.onHand : 0));
          const status =
            min > 0 && available === 0
              ? "Zerado"
              : min > 0 && available < min
                ? "Abaixo do mínimo"
                : m?.maxDoses != null && available > m.maxDoses
                  ? "Acima do máximo"
                  : expired > 0
                    ? "Vencido com saldo"
                    : "Normal";
          rows.push({
            unitId,
            cells: {
              unit: unitName(unitId),
              vaccine: v.name,
              onHand: sum((b) => b.onHand),
              reserved: sum((b) => b.reserved),
              blocked: sum((b) => b.blocked),
              available,
              expiring30: sum((b) => (!b.expired && b.daysToExpiry <= 30 ? b.onHand : 0)),
              expired,
              minimum: min > 0 ? min : null,
              maximum: m?.maxDoses ?? null,
              ruptureOn: null,
              status,
              stockValue: money(Math.round(sum((b) => b.onHand * (costs.get(b.lot.id) ?? 0)))),
            },
          });
        }
    if (kind === "monthly_losses") {
      const groups = new Map<
        string,
        { unitId: string; vaccine: string; reason: string; doses: number; cents: number }
      >();
      for (const mv of db.movements.filter(
        (mv) =>
          mv.kind === "loss" &&
          unitIds.includes(mv.unitId) &&
          !db.movements.some((r) => r.reversesId === mv.id) &&
          dateInUnit(session, mv.recorded.at, mv.unitId) >= from &&
          dateInUnit(session, mv.recorded.at, mv.unitId) <= to,
      )) {
        const reason =
          C.STOCK_LOSS_REASON_LABELS[mv.reason as C.StockLossReason] ?? mv.reason ?? "Sem motivo informado";
        const key = `${mv.unitId}:${mv.lot.product.vaccineName}:${reason}`;
        const g = groups.get(key) ?? {
          unitId: mv.unitId,
          vaccine: mv.lot.product.vaccineName,
          reason,
          doses: 0,
          cents: 0,
        };
        g.doses -= mv.onHandDelta;
        g.cents -= mv.onHandDelta * (costs.get(mv.lot.id) ?? 0);
        groups.set(key, g);
      }
      for (const g of groups.values())
        rows.push({
          unitId: g.unitId,
          cells: {
            unit: unitName(g.unitId),
            vaccine: g.vaccine,
            reason: g.reason,
            doses: g.doses,
            value: money(Math.round(g.cents)),
          },
        });
    }
    if (kind === "monthly_suppliers") {
      const groups = new Map<
        string,
        { unitId: string; supplier: string; vaccine: string; receipts: Set<string>; doses: number; cents: number }
      >();
      for (const r of db.receipts.filter(
        (r) =>
          !r.reversed &&
          unitIds.includes(r.unitId) &&
          dateInUnit(session, r.received.at, r.unitId) >= from &&
          dateInUnit(session, r.received.at, r.unitId) <= to,
      ))
        for (const i of r.items) {
          const vaccine = i.vaccineName;
          const key = `${r.unitId}:${r.supplier.name}:${vaccine}`;
          const g = groups.get(key) ?? {
            unitId: r.unitId,
            supplier: r.supplier.name,
            vaccine,
            receipts: new Set<string>(),
            doses: 0,
            cents: 0,
          };
          g.receipts.add(r.id);
          g.doses += i.doses;
          g.cents += Math.round(Number(i.unitCostPerDose) * 100) * i.doses;
          groups.set(key, g);
        }
      for (const g of groups.values())
        rows.push({
          unitId: g.unitId,
          cells: {
            unit: unitName(g.unitId),
            supplier: g.supplier,
            vaccine: g.vaccine,
            receipts: g.receipts.size,
            doses: g.doses,
            total: money(g.cents),
            perDose: g.doses ? money(Math.round(g.cents / g.doses)) : null,
          },
        });
    }
    return rows.sort((a, b) => String(a.cells.unit).localeCompare(String(b.cells.unit), "pt-BR"));
  }

  function runView(r: MockRun): C.StockRoutineRun {
    let units: C.StockRoutineRun["units"] = null;
    let totals: C.StockRoutineCounts | null = null;
    if (r.counts) {
      units = [];
      totals = {};
      for (const u of readable()) {
        const counts = r.counts[u.id];
        if (!counts) continue;
        units.push({ unitId: u.id, unitName: u.name, counts });
        for (const [k, v] of Object.entries(counts) as [C.StockRoutineCountKey, number][])
          totals[k] = (totals[k] ?? 0) + v;
      }
    }
    const rest: Omit<MockRun, "counts"> & { counts?: unknown } = { ...r };
    delete rest.counts;
    return C.StockRoutineRunSchema.parse({
      ...rest,
      totals,
      units,
      reportId: state.reports.find((x) => x.runId === r.id)?.id ?? null,
    });
  }

  function reportKinds() {
    const costs = canSeeCosts();
    return C.STOCK_SCHEDULED_REPORT_KINDS.filter((k) => costs || !C.STOCK_SCHEDULED_REPORT_CATALOG[k].costsRequired);
  }
  function reportView(id: string, exporting = false): C.StockScheduledReport {
    const r = state.reports.find((x) => x.id === id);
    if (!r || !reportKinds().includes(r.kind)) fail("resource.not_found");
    const readIds = new Set(
      readable()
        .filter((u) => !exporting || hasAt(session, u.id, "reports.export"))
        .map((u) => u.id),
    );
    const costIds = new Set(costUnits());
    const costsRequired = C.STOCK_SCHEDULED_REPORT_CATALOG[r.kind].costsRequired;
    if (exporting && ![...readIds].some((unit) => !costsRequired || costIds.has(unit))) fail("access.forbidden");
    const visible = r.rows.filter((row) => readIds.has(row.unitId) && (!costsRequired || costIds.has(row.unitId)));
    const showCosts = visible.length ? visible.every((row) => costIds.has(row.unitId)) : canSeeCosts();
    const columns = COLUMNS[r.kind].filter((c) => showCosts || !c.cost);
    const keys = new Set(columns.map((c) => c.key));
    const strip = (cells: Record<string, string | number | null>) =>
      Object.fromEntries(Object.entries(cells).filter(([k]) => keys.has(k)));
    const totals: Record<string, string | number | null> = {};
    for (const c of columns.filter((c) => SUMMED.has(c.key) || SUMMED_MONEY.has(c.key))) {
      totals[c.key] = SUMMED_MONEY.has(c.key)
        ? money(visible.reduce((n, row) => n + Math.round(Number(row.cells[c.key] ?? 0) * 100), 0))
        : visible.reduce((n, row) => n + Number(row.cells[c.key] ?? 0), 0);
    }
    return C.StockScheduledReportSchema.parse({
      id: r.id,
      kind: r.kind,
      label: C.STOCK_SCHEDULED_REPORT_CATALOG[r.kind].label,
      periodKey: r.periodKey,
      periodFrom: r.periodFrom,
      periodTo: r.periodTo,
      generatedAt: r.generatedAt,
      rowCount: visible.length,
      company: "Rede de demonstração",
      columns,
      rows: visible.map((row) => strip(row.cells)),
      totals,
      costsHidden: !showCosts && COLUMNS[r.kind].some((c) => c.cost),
      unitsHidden: visible.length < r.rows.length,
      notes: r.notes,
    });
  }
  const csvOf = (header: string[], rows: (string | number | null)[][]) =>
    new Blob(
      [
        "﻿" +
          [header, ...rows]
            .map((row) => row.map((v) => `"${String(v ?? "").replaceAll('"', '""')}"`).join(";"))
            .join("\r\n"),
      ],
      { type: "text/csv;charset=utf-8" },
    );

  // ---------------------------------------------------------------- histórico das movimentações

  function history(query: C.StockAuditMovementQueryParsed, permission: "stock.read" | "reports.export") {
    const units = session.units.filter(
      (u) =>
        hasAt(session, u.id, "stock.read") &&
        hasAt(session, u.id, permission) &&
        (!query.unitId || u.id === query.unitId),
    );
    if (query.unitId && !units.length) fail("validation_failed", "unitId");
    if (!units.length) fail("access.forbidden");
    const to = query.to ?? localNow(units[0]!.timezone).date;
    const from = query.from ?? addDays(to, -29);
    if (from > to) fail("validation_failed", "from");
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= C.STOCK_AUDIT_MAX_DAYS) fail("validation_failed", "from");
    const ids = new Set(units.map((u) => u.id));
    const running = new Map<string, { onHand: number; reserved: number; blocked: number }>();
    const rows: C.StockAuditMovement[] = [];
    for (const m of [...db.movements].sort(
      (a, b) => a.recorded.at.localeCompare(b.recorded.at) || a.id.localeCompare(b.id),
    )) {
      if (!ids.has(m.unitId)) continue;
      const key = `${m.unitId}:${m.lot.id}`;
      const before = running.get(key) ?? { onHand: 0, reserved: 0, blocked: 0 };
      const after = {
        onHand: before.onHand + m.onHandDelta,
        reserved: before.reserved + m.reservedDelta,
        blocked: before.blocked + m.blockedDelta,
      };
      running.set(key, after);
      const day = dateInUnit(session, m.recorded.at, m.unitId);
      if (day < from || day > to) continue;
      if (query.kind && m.kind !== query.kind) continue;
      if (query.vaccineId && m.lot.product.vaccineId !== query.vaccineId) continue;
      if (query.lotId && m.lot.id !== query.lotId) continue;
      if (
        query.recordedBy === "system"
          ? m.recorded.userId !== null
          : query.recordedBy && m.recorded.userId !== query.recordedBy
      )
        continue;
      const receipt = m.receiptId ? db.receipts.find((r) => r.id === m.receiptId) : null;
      rows.push(
        C.StockAuditMovementSchema.parse({
          id: m.id,
          recordedAt: m.recorded.at,
          unitId: m.unitId,
          unitName: m.unitName,
          kind: m.kind,
          vaccineId: m.lot.product.vaccineId,
          vaccineName: m.lot.product.vaccineName,
          tradeName: m.lot.product.tradeName,
          lotId: m.lot.id,
          lotNumber: m.lot.lotNumber,
          expiresOn: m.lot.expiresOn,
          onHandDelta: m.onHandDelta,
          reservedDelta: m.reservedDelta,
          blockedDelta: m.blockedDelta,
          before: { ...before, available: before.onHand - before.reserved - before.blocked },
          after: { ...after, available: after.onHand - after.reserved - after.blocked },
          document: receipt
            ? { type: "receipt", id: receipt.id, label: `NF ${String(receipt.invoice.number)}` }
            : m.requestId
              ? { type: "stock_request", id: m.requestId, label: C.STOCK_AUDIT_DOCUMENT_TYPE_LABELS.stock_request }
              : m.blockId
                ? { type: "stock_block", id: m.blockId, label: "Bloqueio" }
                : null,
          reason: m.reason,
          note: m.note,
          recordedBy: m.recorded.userId ? { id: m.recorded.userId, name: m.recorded.name } : null,
          authorizedBy: null,
          reversesId: m.reversesId,
          reversedById: db.movements.find((r) => r.reversesId === m.id)?.id ?? null,
        }),
      );
    }
    return { rows: rows.reverse(), from, to };
  }

  return {
    async alertRules() {
      await read();
      const costs = canSeeCosts();
      return C.StockAlertRuleListSchema.parse({
        items: C.STOCK_ALERT_KINDS.filter((k) => costs || !C.STOCK_ALERT_RULE_CATALOG[k].costs).map(ruleView),
        canManage: manager(),
      });
    },
    async updateAlertRule(kind, input) {
      await read();
      if (!manager()) fail("access.forbidden");
      const data = parse(C.StockAlertRuleUpdateSchema, input);
      const def = C.STOCK_ALERT_RULE_CATALOG[kind];
      if (def.costs && !canSeeCosts()) fail("resource.not_found");
      if (def.locked && (!data.enabled || data.priority !== null || data.threshold !== null))
        fail("stock.alert_rule_locked");
      if (C.stockAlertRuleProblem(kind, data))
        fail("validation_failed", def.notificationRoutine && !data.enabled ? "enabled" : "threshold");
      state.rules.set(kind, {
        enabled: def.notificationRoutine ? true : data.enabled,
        priority: data.priority,
        threshold: def.threshold ? data.threshold : null,
        updated: stamp(session),
      });
      return ruleView(kind);
    },
    async routines() {
      await read();
      const tz = timezone();
      return C.StockRoutineListSchema.parse({
        items: C.STOCK_ROUTINES.map((routine) => {
          const def = C.STOCK_ROUTINE_CATALOG[routine];
          const period = periodOf(routine, tz);
          const mine = state.runs.filter((r) => r.routine === routine);
          const last = mine.at(-1);
          const current = mine.filter((r) => r.periodKey === period.key);
          return {
            routine,
            label: def.label,
            cadence: def.cadence,
            description: def.description,
            currentPeriodKey: period.key,
            due: period.due,
            lastRun: last ? runView(last) : null,
            lastSuccessAt: mine.filter((r) => r.status === "succeeded").at(-1)?.finishedAt ?? null,
            canReprocess: period.due && !current.some((r) => r.status === "succeeded" || r.status === "running"),
          };
        }),
        timezone: tz,
        canManage: manager(),
      });
    },
    async routineRuns(input) {
      await read();
      const q = parse(C.StockRoutineRunListQuerySchema, input);
      const rows = [...state.runs].reverse().filter((r) => !q.routine || r.routine === q.routine);
      const start = q.cursor ? rows.findIndex((r) => r.id === q.cursor) + 1 : 0;
      if (q.cursor && !start) fail("validation_failed", "cursor");
      const page = rows.slice(start, start + q.limit);
      return C.StockRoutineRunPageSchema.parse({
        items: page.map(runView),
        nextCursor: start + page.length < rows.length ? page.at(-1)!.id : null,
      });
    },
    async runRoutine(routine) {
      await read();
      if (!manager()) fail("access.forbidden");
      const period = periodOf(C.StockRoutineSchema.parse(routine), timezone());
      if (!period.due) fail("stock.routine_not_due");
      const current = state.runs.filter((r) => r.routine === routine && r.periodKey === period.key);
      if (current.some((r) => r.status === "succeeded")) fail("stock.routine_done");
      if (current.some((r) => r.status === "running")) fail("stock.routine_running");
      const unitIds = session.units.map((u) => u.id);
      const at = now();
      const run: MockRun = {
        id: stockId(db),
        routine,
        periodKey: period.key,
        periodFrom: period.from,
        periodTo: period.to,
        attempt: (current.at(-1)?.attempt ?? 0) + 1,
        status: "succeeded",
        startedAt: at,
        finishedAt: at,
        nextAttemptAt: null,
        errorCode: null,
        requestedBy: session.user.name,
        counts: countsFor(routine, unitIds),
      };
      const kind = REPORT_OF[routine];
      if (kind) {
        const rows = reportRows(kind, period.from, period.to, unitIds);
        for (const row of rows) {
          const c = run.counts![row.unitId];
          if (c) c.reportRows = (c.reportRows ?? 0) + 1;
        }
        state.reports.push({
          id: stockId(db),
          kind,
          periodKey: period.key,
          periodFrom: period.from,
          periodTo: period.to,
          generatedAt: at,
          runId: run.id,
          rows,
          notes: kind === "monthly_profitability" ? ["Sem vendas confirmadas no mês."] : [],
        });
      }
      state.runs.push(run);
      return runView(run);
    },
    async dailySummary(input) {
      await read();
      const q = parse(C.StockDailySummaryQuerySchema, input);
      const units = readable().filter((u) => !q.unitId || u.id === q.unitId);
      if (q.unitId && !units.length) fail("validation_failed", "unitId");
      const source: Record<C.StockDailySummaryItemKey, { routine: C.StockRoutine; keys: C.StockRoutineCountKey[] }> = {
        criticalStock: { routine: "daily_critical_stock", keys: ["belowMinimum", "outOfStock"] },
        expiring30Doses: { routine: "daily_expiry", keys: ["expiring30Doses"] },
        purchaseRecommended: { routine: "daily_purchase_suggestions", keys: ["purchaseRecommended"] },
        pendingTransfers: { routine: "daily_transfer_suggestions", keys: ["pendingTransfers"] },
        rupture7d: { routine: "daily_rupture", keys: ["rupture7d"] },
        integrityIssues: {
          routine: "daily_integrity",
          keys: [
            "ledgerDivergences",
            "reservationDivergences",
            "blockedMismatches",
            "expiredFreeLots",
            "pendingLedgerDivergences",
          ],
        },
        registrationPending: { routine: "daily_integrity", keys: ["pendingRegistrationDoses"] },
      };
      const routines = [...new Set(Object.values(source).map((s) => s.routine))];
      const date = periodOf("daily_expiry", timezone()).key;
      const done = new Map(
        state.runs.filter((r) => r.periodKey === date && r.status === "succeeded").map((r) => [r.routine, r]),
      );
      const items = C.STOCK_DAILY_SUMMARY_ITEMS.flatMap((key) => {
        const s = source[key];
        const run = done.get(s.routine);
        if (!run) return [];
        const value = units.reduce((n, u) => n + s.keys.reduce((m, k) => m + (run.counts?.[u.id]?.[k] ?? 0), 0), 0);
        return [{ key, label: C.STOCK_DAILY_SUMMARY_ITEM_LABELS[key], value, routine: s.routine }];
      });
      const missing = routines.filter((r) => !done.has(r));
      if (!items.length)
        return C.StockDailySummarySchema.parse({ date: null, generatedAt: null, text: null, items, missing });
      const scope = q.unitId ? units[0]!.name : "da rede";
      return C.StockDailySummarySchema.parse({
        date,
        generatedAt: [...done.values()]
          .map((r) => r.finishedAt!)
          .sort()
          .at(-1)!,
        text: `Estoque ${scope}: ${items.map((i) => `${i.label.toLowerCase()}: ${String(i.value)}`).join(", ")}.`,
        items,
        missing,
      });
    },
    async scheduledReports(input) {
      await read();
      const q = parse(C.StockScheduledReportListQuerySchema, input);
      const kinds = reportKinds().filter((k) => !q.kind || k === q.kind);
      const rows = [...state.reports].reverse().filter((r) => kinds.includes(r.kind));
      const start = q.cursor ? rows.findIndex((r) => r.id === q.cursor) + 1 : 0;
      if (q.cursor && !start) fail("validation_failed", "cursor");
      const page = rows.slice(start, start + q.limit);
      return C.StockScheduledReportPageSchema.parse({
        items: page.map((r) => ({
          id: r.id,
          kind: r.kind,
          label: C.STOCK_SCHEDULED_REPORT_CATALOG[r.kind].label,
          periodKey: r.periodKey,
          periodFrom: r.periodFrom,
          periodTo: r.periodTo,
          generatedAt: r.generatedAt,
          rowCount: reportView(r.id).rowCount,
        })),
        nextCursor: start + page.length < rows.length ? page.at(-1)!.id : null,
      });
    },
    async scheduledReport(id) {
      await read();
      return reportView(id);
    },
    async exportScheduledReport(id) {
      await read();
      const report = reportView(id, true);
      const blob = csvOf(
        report.columns.map((c) => c.label),
        [
          ...report.rows.map((row) => report.columns.map((c) => row[c.key] ?? null)),
          report.columns.map((c, i) => (i === 0 ? "Total" : (report.totals?.[c.key] ?? null))),
        ],
      );
      return { blob, fileName: `${report.kind}-${report.periodKey}.csv` };
    },
    async auditMovements(input) {
      await read();
      const q = parse(C.StockAuditMovementQuerySchema, input);
      const { rows } = history(q, "stock.read");
      const start = q.cursor ? rows.findIndex((r) => r.id === q.cursor) + 1 : 0;
      if (q.cursor && !start) fail("validation_failed", "cursor");
      const page = rows.slice(start, start + q.limit);
      return C.StockAuditMovementPageSchema.parse({
        items: page,
        nextCursor: start + page.length < rows.length ? page.at(-1)!.id : null,
      });
    },
    async exportAuditMovements(input) {
      await read();
      const q = parse(C.StockAuditMovementQuerySchema, input);
      const { rows, from, to } = history(q, "reports.export");
      const blob = csvOf(
        [
          "Data e hora",
          "Unidade",
          "Tipo",
          "Vacina",
          "Lote",
          "Físico (mov.)",
          "Físico antes",
          "Físico depois",
          "Documento",
          "Registrado por",
        ],
        rows
          .slice(0, C.STOCK_AUDIT_EXPORT_MAX_ROWS)
          .map((m) => [
            m.recordedAt,
            m.unitName,
            C.STOCK_MOVEMENT_KIND_LABELS[m.kind],
            m.vaccineName,
            m.lotNumber,
            m.onHandDelta,
            m.before.onHand,
            m.after.onHand,
            m.document?.label ?? null,
            m.recordedBy?.name ?? "Rotina do sistema",
          ]),
      );
      return { blob, fileName: `historico-estoque-${from}-a-${to}.csv` };
    },
  };
}
