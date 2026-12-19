import * as C from "@sl/contracts";
import type { DashboardManagementData } from "@/features/dashboard/data";
import { MANAGEMENT_PERMISSION, isoDay, managementUnits } from "@/features/dashboard/management-shared";
import { parseInput } from "@/lib/api/response";
import { ProblemError, problemFromCode } from "@/lib/api/problem";

const DAY = 86400000;
const at = (day: string) => Date.parse(`${day}T12:00:00Z`);
const shifted = (day: string, days: number) => isoDay(new Date(at(day) + days * DAY));
function dates(from: string, to: string) {
  const result: string[] = [];
  for (let time = at(from); time <= at(to); time += DAY) result.push(isoDay(new Date(time)));
  return result;
}
function previousYear(day: string) {
  const date = new Date(at(day));
  const month = date.getUTCMonth();
  date.setUTCFullYear(date.getUTCFullYear() - 1);
  if (date.getUTCMonth() !== month) date.setUTCDate(0);
  return isoDay(date);
}
function daily(day: string, units: number): Record<C.DashboardIndicator, number> {
  const seed = Math.floor(at(day) / DAY) % 7;
  const sales = (10 + seed) * units;
  const applied = (18 + seed) * units;
  const sold = sales * 175;
  // A receita vem das doses aplicadas; a diferença para o vendido é o que os clientes adiantaram (ADR-0055).
  const revenue = applied * 80;
  const losses = (20 + seed * 2) * units;
  const cost = applied * 45 + losses;
  const expenses = (200 + seed * 10) * units;
  return {
    net_revenue: revenue,
    vaccine_cost: cost,
    expenses,
    result: revenue - cost - expenses,
    margin: ((revenue - cost - expenses) / revenue) * 100,
    sales_total: sold,
    customer_advances: sold - revenue,
    sales_count: sales,
    average_ticket: 175,
    doses_sold: sales * 2,
    doses_applied: applied,
    losses_cost: losses,
  };
}
function totals(from: string, to: string, units: number) {
  const sum = Object.fromEntries(C.DASHBOARD_INDICATORS.map((key) => [key, 0])) as Record<C.DashboardIndicator, number>;
  for (const day of dates(from, to)) {
    const values = daily(day, units);
    for (const key of C.DASHBOARD_INDICATORS) sum[key] += values[key];
  }
  sum.margin = sum.net_revenue ? (sum.result / sum.net_revenue) * 100 : 0;
  sum.average_ticket = sum.sales_count ? sum.sales_total / sum.sales_count : 0;
  return sum;
}
const numberText = (value: number, kind: C.DashboardValueKind) =>
  kind === "count" ? String(Math.round(value)) : value.toFixed(2);
function groupStart(day: string, group: C.DashboardGroup) {
  if (group === "month") return `${day.slice(0, 7)}-01`;
  if (group === "week") return shifted(day, -((new Date(at(day)).getUTCDay() + 6) % 7));
  return day;
}

/** Agregados sintéticos, sem relógio, aleatoriedade, pessoas, rede ou estado compartilhado. */
export function createDashboardManagementMock(session: C.SessionContext): DashboardManagementData {
  function unitsFor(unitId?: string) {
    const allowed = managementUnits(session);
    if (
      !session.networkPermissions.includes(MANAGEMENT_PERMISSION) &&
      !session.permissions.includes(MANAGEMENT_PERMISSION)
    )
      throw new ProblemError(problemFromCode("access.forbidden"));
    if (unitId && !allowed.some((unit) => unit.id === unitId))
      throw new ProblemError(problemFromCode("access.forbidden"));
    return unitId ? allowed.filter((unit) => unit.id === unitId) : allowed;
  }
  return {
    async management(input) {
      const query = parseInput(C.DashboardManagementQuerySchema, input);
      const units = unitsFor(query.unitId);
      const current = totals(query.from, query.to, units.length);
      const duration = Math.round((at(query.to) - at(query.from)) / DAY) + 1;
      const comparedPeriod =
        query.compare === "last_year"
          ? { from: previousYear(query.from), to: previousYear(query.to) }
          : { from: shifted(query.from, -duration), to: shifted(query.from, -1) };
      const compared = totals(comparedPeriod.from, comparedPeriod.to, units.length);
      const groups = new Map<string, Record<C.DashboardIndicator, number>>();
      for (const day of dates(query.from, query.to)) {
        const key = groupStart(day, query.groupBy);
        const values = daily(day, units.length);
        const existing = groups.get(key);
        if (existing) for (const indicator of C.DASHBOARD_SERIES) existing[indicator] += values[indicator];
        else groups.set(key, values);
      }
      return C.DashboardManagementSchema.parse({
        unitId: query.unitId ?? null,
        period: { from: query.from, to: query.to },
        comparedPeriod,
        groupBy: query.groupBy,
        compare: query.compare,
        indicators: C.DASHBOARD_INDICATORS.map((key) => ({
          key,
          kind: C.DASHBOARD_INDICATOR_KINDS[key],
          current: numberText(current[key], C.DASHBOARD_INDICATOR_KINDS[key]),
          compared: numberText(compared[key], C.DASHBOARD_INDICATOR_KINDS[key]),
          variation:
            compared[key] === 0 ? null : (((current[key] - compared[key]) / Math.abs(compared[key])) * 100).toFixed(2),
        })),
        series: C.DASHBOARD_SERIES.map((key) => ({
          key,
          points: [...groups].map(([period, values]) => ({
            period,
            value: numberText(values[key], C.DASHBOARD_INDICATOR_KINDS[key]),
          })),
        })),
        receivables: {
          overdue: C.DASHBOARD_OVERDUE_BUCKETS.map((bucket, index) => ({
            bucket,
            amount: (units.length * (4 - index) * 250).toFixed(2),
          })),
          personSalesOpenOver30Days: (units.length * 750).toFixed(2),
        },
        stock: {
          belowMinimum: units.length * 2,
          expiring30: { doses: units.length * 12, cost: (units.length * 540).toFixed(2) },
          expiring60: { doses: units.length * 24, cost: (units.length * 1080).toFixed(2) },
        },
        generatedAt: "2026-12-02T12:00:00.000Z",
      });
    },
    async breakdown(input) {
      const query = parseInput(C.DashboardBreakdownQuerySchema, input);
      const units = unitsFor(query.unitId);
      const kind = C.DASHBOARD_INDICATOR_KINDS[query.indicator];
      const total = totals(query.from, query.to, units.length)[query.indicator];
      let rows: C.DashboardBreakdown["rows"];
      if (query.dimension === "day")
        rows = dates(query.from, query.to).map((day) => ({
          key: day,
          label: new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" }).format(new Date(at(day))),
          value: numberText(daily(day, units.length)[query.indicator], kind),
        }));
      else if (query.dimension === "unit")
        rows = units.map((unit, index) => ({
          key: unit.id,
          label: `Unidade exemplo ${index + 1}`,
          value: numberText(totals(query.from, query.to, 1)[query.indicator], kind),
        }));
      else {
        const labels =
          query.dimension === "payment_method"
            ? ["Pix", "Cartão de crédito", "Dinheiro"]
            : query.dimension === "category"
              ? ["Estrutura", "Serviços", "Outras despesas"]
              : ["Vacina exemplo A", "Vacina exemplo B", "Vacina exemplo sem custo"];
        const zeroCost = query.dimension === "vaccine" && ["vaccine_cost", "losses_cost"].includes(query.indicator);
        const scale = kind === "count" ? 1 : 100;
        const integer = Math.round(total * scale);
        const first = Math.floor(integer * 0.6);
        const second = zeroCost ? integer - first : Math.floor(integer * 0.3);
        rows = labels.map((label, index) => ({
          key: `${query.dimension}-${index + 1}`,
          label,
          value: numberText([first, second, integer - first - second][index]! / scale, kind),
          ...(zeroCost && index === 2 ? { zeroCost: true } : {}),
        }));
      }
      if (query.dimension !== "day") rows.sort((a, b) => Number(b.value) - Number(a.value));
      return C.DashboardBreakdownSchema.parse({
        indicator: query.indicator,
        dimension: query.dimension,
        kind,
        rows,
        total: numberText(total, kind),
      });
    },
  };
}
