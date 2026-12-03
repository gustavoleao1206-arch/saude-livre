import { describe, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import { createDashboardManagementMock } from "@/mocks/dashboard-management/data";
import { managerSession } from "./unit-session";
import { defaultGroup, periodFor, readFilters } from "@/features/dashboard/management-shared";

const permission = "dashboard.management.read" as const;
const base = getMockSession("admin");
const session: C.SessionContext = {
  ...base,
  permissions: [...base.permissions, permission],
  networkPermissions: [...base.networkPermissions, permission],
};
const query = { from: "2026-11-01", to: "2026-11-30" };

describe("Mock gerencial", () => {
  it("agrega só MCZ e REC, aceita REC e recusa SSA ou a ativa sem permissão", async () => {
    const api = createDashboardManagementMock(managerSession);
    const [mcz, rec, ssa] = managerSession.units;
    const total = await api.management(query);
    const local = await api.management({ ...query, unitId: mcz!.id });
    expect(await api.management({ ...query, unitId: rec!.id })).toMatchObject({
      unitId: rec!.id,
      indicators: local.indicators,
    });
    expect(Number(total.indicators[0]!.current)).toBe(Number(local.indicators[0]!.current) * 2);
    const detailQuery = { ...query, indicator: "net_revenue", dimension: "unit" } as const;
    const detail = await api.breakdown(detailQuery);
    expect(detail.rows.map((row) => row.key).sort()).toEqual([mcz!.id, rec!.id].sort());
    await expect(api.management({ ...query, unitId: ssa!.id })).rejects.toMatchObject({ code: "access.forbidden" });
    await expect(api.breakdown({ ...detailQuery, unitId: ssa!.id })).rejects.toMatchObject({
      code: "access.forbidden",
    });
    const blocked = createDashboardManagementMock({ ...managerSession, activeUnitId: ssa!.id, permissions: [] });
    await expect(blocked.management({ ...query, unitId: rec!.id })).rejects.toMatchObject({ code: "access.forbidden" });
    await expect(blocked.breakdown({ ...detailQuery, unitId: rec!.id })).rejects.toMatchObject({
      code: "access.forbidden",
    });
  });
  it("valida respostas, mantém determinismo e os dez indicadores", async () => {
    const api = createDashboardManagementMock(session);
    const result = await api.management(query);
    expect(C.DashboardManagementSchema.parse(result)).toEqual(result);
    expect(await api.management(query)).toEqual(result);
    expect(result.indicators.map((item) => item.key)).toEqual(C.DASHBOARD_INDICATORS);
    const value = (key: C.DashboardIndicator) => Number(result.indicators.find((item) => item.key === key)!.current);
    expect(value("result")).toBe(value("net_revenue") - value("vaccine_cost") - value("expenses"));
    expect(value("margin")).toBeCloseTo((value("result") / value("net_revenue")) * 100, 2);
    expect(result.comparedPeriod).toEqual({ from: "2026-10-02", to: "2026-10-31" });
  });
  it("recusa consultas inválidas com validation_failed e caminho do campo", async () => {
    const api = createDashboardManagementMock(session);
    for (const range of [
      { from: "2025-01-01", to: "2026-11-30" },
      { from: "2026-12-01", to: "2026-11-01" },
    ]) {
      await expect(api.management(range)).rejects.toMatchObject({
        code: "validation_failed",
        problem: { errors: expect.arrayContaining([expect.objectContaining({ path: "to" })]) },
      });
      await expect(api.breakdown({ ...range, indicator: "net_revenue", dimension: "day" })).rejects.toMatchObject({
        code: "validation_failed",
      });
    }
    await expect(api.breakdown({ ...query, indicator: "margin", dimension: "category" })).rejects.toMatchObject({
      code: "validation_failed",
    });
  });
  it("respeita a permissão e a unidade ativa, sem inferir permissão de outras unidades", async () => {
    const none = createDashboardManagementMock({ ...base, permissions: [], networkPermissions: [] });
    await expect(none.management(query)).rejects.toMatchObject({ code: "access.forbidden" });
    await expect(none.breakdown({ ...query, indicator: "net_revenue", dimension: "unit" })).rejects.toMatchObject({
      code: "access.forbidden",
    });
    const local = { ...session, networkPermissions: [] };
    const api = createDashboardManagementMock(local);
    expect((await api.management(query)).unitId).toBeNull();
    expect(await api.management(query)).toMatchObject({
      indicators: (await api.management({ ...query, unitId: local.activeUnitId })).indicators,
    });
    await expect(
      api.management({ ...query, unitId: session.units.find((unit) => unit.id !== session.activeUnitId)!.id }),
    ).rejects.toMatchObject({ code: "access.forbidden" });
    await expect(
      api.breakdown({
        ...query,
        unitId: session.units.find((unit) => unit.id !== session.activeUnitId)!.id,
        indicator: "expenses",
        dimension: "unit",
      }),
    ).rejects.toMatchObject({ code: "access.forbidden" });
  });
  it("fecha todas as combinações do detalhamento com o indicador, inclusive doses inteiras", async () => {
    const api = createDashboardManagementMock(session);
    for (const unitId of [undefined, session.activeUnitId]) {
      const result = await api.management({ ...query, unitId });
      for (const indicator of C.DASHBOARD_INDICATORS) {
        for (const dimension of C.DASHBOARD_BREAKDOWNS[indicator] ?? []) {
          const detail = await api.breakdown({ ...query, unitId, indicator, dimension });
          expect(C.DashboardBreakdownSchema.parse(detail)).toEqual(detail);
          expect(detail.total).toBe(result.indicators.find((item) => item.key === indicator)!.current);
          expect(detail.rows.reduce((sum, row) => sum + Math.round(Number(row.value) * 100), 0)).toBe(
            Math.round(Number(detail.total) * 100),
          );
          if (detail.kind === "count")
            expect(detail.rows.every((row) => Number.isInteger(Number(row.value)))).toBe(true);
          if (dimension === "day")
            expect(detail.rows.map((row) => row.key)).toEqual(detail.rows.map((row) => row.key).sort());
          else
            expect(detail.rows.map((row) => Number(row.value))).toEqual(
              detail.rows.map((row) => Number(row.value)).sort((a, b) => b - a),
            );
        }
      }
    }
    const cost = await api.breakdown({ ...query, indicator: "vaccine_cost", dimension: "vaccine" });
    expect(cost.rows).toContainEqual(expect.objectContaining({ zeroCost: true, value: "0.00" }));
  });
  it("soma cada série corretamente em dia, semana e mês e trata ano bissexto", async () => {
    const api = createDashboardManagementMock(session);
    for (const groupBy of C.DASHBOARD_GROUPS) {
      const result = await api.management({ from: "2026-10-20", to: "2026-12-02", groupBy });
      for (const series of result.series)
        expect(series.points.reduce((sum, point) => sum + Number(point.value), 0)).toBe(
          Number(result.indicators.find((item) => item.key === series.key)!.current),
        );
    }
    expect(
      (await api.management({ from: "2024-02-29", to: "2024-02-29", compare: "last_year" })).comparedPeriod,
    ).toEqual({ from: "2023-02-28", to: "2023-02-28" });
  });
});
describe("Períodos e URL do painel", () => {
  it("aceita REC pela URL e descarta SSA sem permissão", () => {
    for (const unit of managerSession.units) {
      const filters = readFilters(new URLSearchParams({ unitId: unit.id }), "2026-12-02", managerSession);
      expect(filters.query.unitId).toBe(unit.code === "SSA-01" ? undefined : unit.id);
    }
  });
  it("calcula atalhos e agrupamento padrão pelas datas", () => {
    expect(periodFor("month", "2026-12-02")).toEqual({ from: "2026-12-01", to: "2026-12-02" });
    expect(periodFor("last_month", "2026-01-02")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(periodFor("days30", "2026-12-02")).toEqual({ from: "2026-11-03", to: "2026-12-02" });
    expect(periodFor("days90", "2026-12-02")).toEqual({ from: "2026-09-04", to: "2026-12-02" });
    expect(periodFor("year", "2026-12-02")).toEqual({ from: "2026-01-01", to: "2026-12-02" });
    expect(defaultGroup("2026-11-01", "2026-11-30")).toBe("day");
    expect(defaultGroup("2026-10-01", "2026-11-30")).toBe("week");
    expect(defaultGroup("2026-01-01", "2026-11-30")).toBe("month");
  });
  it("descarta filtros não reconhecidos e unidade sem permissão", () => {
    const filters = readFilters(
      new URLSearchParams("unitId=qualquer&groupBy=invalid&compare=invalid&from=nome&email=teste"),
      "2026-12-02",
      session,
    );
    expect(filters.query).toEqual({ from: "2026-12-01", to: "2026-12-02", groupBy: "day", compare: "previous" });
  });
});
