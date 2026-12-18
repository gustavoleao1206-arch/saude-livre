// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { createReportsMock, resetReportsMocks } from "@/mocks/reports/data";
import { getMockSession } from "@/mocks/session";
const query = { from: "2026-11-01", to: "2026-11-28" };
beforeEach(() => {
  resetReportsMocks();
  vi.useRealTimers();
});

afterEach(() => vi.restoreAllMocks());

describe("massa de relatórios", () => {
  it("valida todas as combinações, compara e produz a mesma massa", async () => {
    const session = getMockSession();
    const api = createReportsMock(session);
    for (const code of C.REPORT_CODES) {
      const definition = C.REPORT_CATALOG[code];
      for (const groupBy of definition.groups) {
        for (const compare of definition.compare && !C.REPORT_TIME_GROUPS.includes(groupBy)
          ? C.REPORT_COMPARES
          : (["none"] as const)) {
          const q = {
            ...(definition.period === "range" ? query : definition.period === "as_of" ? { to: query.to } : {}),
            groupBy,
            compare,
            unitIds: session.activeUnitId,
          };
          const result = await api.table(code, q);
          expect(C.ReportTableSchema.safeParse(result).success).toBe(true);
          expect(result.columns).toEqual(C.reportColumns(code, groupBy, compare));
          expect(await api.table(code, q)).toEqual(result);
          if (compare !== "none") {
            expect(result.columns.some((column) => column.key.endsWith("Previous"))).toBe(true);
            expect(result.rows[0]!.values[result.columns.find((column) => column.key.endsWith("Variation"))!.key]).toBe(
              25,
            );
            expect(result.query.comparedFrom).toBe(C.reportComparedPeriod(query.from, query.to, compare)?.from);
          }
        }
      }
    }
  });
  it.each(["recepcao", "caixa", "aplicador"] as const)("%s não vê nem exporta", async (profile) => {
    const api = createReportsMock(getMockSession(profile));
    await expect(api.catalog()).rejects.toMatchObject({ code: "access.forbidden" });
    await expect(api.options()).rejects.toMatchObject({ code: "access.forbidden" });
    await expect(api.table("applied-doses", query)).rejects.toMatchObject({ code: "access.forbidden" });
    await expect(api.exportCsv("applied-doses", query)).rejects.toMatchObject({ code: "access.forbidden" });
  });
  it("opções exigem somente reports.read e são coerentes com as tabelas", async () => {
    const session = getMockSession("financeiro");
    session.permissions = ["reports.read"];
    session.networkPermissions = [];
    const api = createReportsMock(session);
    const options = await api.options();
    expect(C.ReportOptionsSchema.safeParse(options).success).toBe(true);
    expect(options.vaccines.length).toBeGreaterThan(0);
    expect(options.packages.length).toBeGreaterThan(0);
    for (const vaccine of options.vaccines) {
      const result = await api.table("applied-doses", { ...query, vaccineId: vaccine.id, groupBy: "vaccine" });
      expect(result.rows[0]!.values.vaccine).toBe(vaccine.name);
    }
    for (const pack of options.packages) {
      const result = await api.table("packages", {
        ...query,
        unitIds: session.activeUnitId,
        packageId: pack.id,
        groupBy: "package",
      });
      expect(result.rows[0]!.values.package).toBe(pack.name);
    }
  });
  it("auditor lê, não exporta nem imprime e recebe medidas restritas nulas", async () => {
    const session = getMockSession("auditor");
    session.permissions = session.permissions.filter((p) => p !== "finance.read");
    session.networkPermissions = session.networkPermissions.filter((p) => p !== "finance.read");
    const api = createReportsMock(session);
    expect((await api.catalog()).items.every((item) => item.exportUnitIds.length === 0)).toBe(true);
    const table = await api.table("cash-sessions", query);
    for (const measure of C.reportMeasures("cash-sessions", "session").filter((m) => m.restricted))
      expect(table.rows[0]!.values[measure.key]).toBeNull();
    await expect(api.exportCsv("applied-doses", query)).rejects.toMatchObject({ code: "access.forbidden" });
    await expect(api.print("applied-doses", query)).rejects.toMatchObject({ code: "access.forbidden" });
  });
  it.each(["admin", "gerente", "financeiro"] as const)("%s exporta nas unidades permitidas", async (profile) => {
    const session = getMockSession(profile);
    const api = createReportsMock(session);
    const catalog = await api.catalog();
    expect(catalog.items[0]!.exportUnitIds).toEqual(session.units.map((u) => u.id));
    const file = await api.exportCsv("applied-doses", query);
    expect(file.fileName).toBe("doses-aplicadas_2026-11-01_2026-11-28.csv");
    expect(file.blob.type).toBe("text/csv;charset=utf-8");
    expect(file.blob.size).toBeGreaterThan(100);
    const bytes = new Uint8Array(await file.blob.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([239, 187, 191]);
    const csv = await file.blob.text();
    expect(csv).toContain("Vacina;Aplicadas;Estornadas\r\n");
    expect(csv).toContain("Total;1250;1250");
  });
  it("gerente não alcança outra unidade; sem MFA não exporta", async () => {
    const session = getMockSession("gerente");
    await expect(
      createReportsMock(session).table("applied-doses", { ...query, unitIds: getMockSession().units[1]!.id }),
    ).rejects.toMatchObject({ code: "access.unit_not_allowed" });
    session.user.mfaEnrolled = false;
    await expect(createReportsMock(session).print("applied-doses", query)).rejects.toMatchObject({
      code: "access.forbidden",
    });
  });
  it("soma CSV e impressão na cota da pessoa, expira em uma hora e permite reset", async () => {
    vi.spyOn(Date, "now").mockReturnValue(10000000);
    const api = createReportsMock(getMockSession());
    for (let i = 0; i < 30; i++)
      await (i % 2 ? api.print("applied-doses", query) : api.exportCsv("applied-doses", query));
    await expect(createReportsMock(getMockSession()).print("applied-doses", query)).rejects.toMatchObject({
      status: 429,
      code: "report.export_limit_reached",
      problem: { retryAfterSeconds: 3600 },
    });
    await expect(createReportsMock(getMockSession("financeiro")).print("applied-doses", query)).resolves.toBeDefined();
    vi.spyOn(Date, "now").mockReturnValue(13600000);
    await expect(api.print("applied-doses", query)).resolves.toBeDefined();
    resetReportsMocks();
    await expect(api.print("applied-doses", query)).resolves.toBeDefined();
    vi.restoreAllMocks();
  });
  it.each([
    ["expiry", { from: "2026-11-01" }, "from"],
    [
      "packages",
      {
        ...query,
        unitIds: getMockSession()
          .units.map((u) => u.id)
          .join(","),
      },
      "unitIds",
    ],
    ["applied-doses", { from: "2025-01-01", to: "2026-11-28" }, "to"],
    ["applied-doses", { ...query, groupBy: "lot" }, "groupBy"],
    ["applied-doses", { ...query, groupBy: "day", compare: "previous_period" }, "compare"],
    ["appointments", { ...query, vaccineId: getMockSession().activeUnitId }, "vaccineId"],
  ] as const)("valida %s antes de acessar os dados", async (code, q, path) => {
    await expect(createReportsMock(getMockSession()).table(code, q)).rejects.toMatchObject({
      code: "validation_failed",
      problem: { errors: expect.arrayContaining([expect.objectContaining({ path })]) },
    });
  });
  it("tem relatório vazio e notas; sem unidade consulta todas as legíveis", async () => {
    const api = createReportsMock(getMockSession());
    expect((await api.table("package-demand", query)).rows).toEqual([]);
    const expiry = await api.table("expiry", {});
    expect(expiry.notes).toContain("Lotes sem custo entram a zero.");
    expect(expiry.query.unitIds).toHaveLength(5);
  });
});
