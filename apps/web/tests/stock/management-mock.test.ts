// API fictícia da inteligência gerencial do estoque (ADR-0045 etapa 5; 0.55.0): as mesmas regras da API real
// (apps/api/src/modules/stock/stock-management.service.ts e stock-audit-history.service.ts) sobre a massa sintética de
// src/mocks/supplies. O relógio fictício fica numa sexta-feira às 12h de Maceió (as rotinas do dia já podem rodar).
import { beforeEach, describe, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { admin, manager, unitId } from "./fixtures";

const aplicador = () => getMockSession("aplicador");
const problem = (code: C.ProblemCode, path?: string) => ({
  problem: path ? { code, errors: [expect.objectContaining({ path })] } : { code },
});
const csv = async (blob: Blob) => (await blob.text()).replace(/^﻿/, "").split("\r\n");

beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});

describe("regras dos alertas", () => {
  it("lista na ordem do catálogo, esconde as de custo sem custos e só o gestor da rede muda", async () => {
    const rules = await createStockMock(admin()).alertRules();
    expect(rules.canManage).toBe(true);
    expect(rules.items.map((r) => r.kind)).toEqual([...C.STOCK_ALERT_KINDS]);
    expect(rules.items.find((r) => r.kind === "recall_active")).toMatchObject({ locked: true, enabled: true });

    const vaccinator = await createStockMock(aplicador()).alertRules();
    expect(vaccinator.canManage).toBe(false);
    expect(vaccinator.items.some((r) => r.costs)).toBe(false);

    await expect(
      createStockMock(manager()).updateAlertRule("lot_expiring", { enabled: true, priority: null, threshold: 45 }),
    ).rejects.toMatchObject(problem("access.forbidden"));
  });

  it("recusa mexer nos alertas de segurança e o limite fora da faixa", async () => {
    const api = createStockMock(admin());
    await expect(
      api.updateAlertRule("recall_active", { enabled: false, priority: null, threshold: null }),
    ).rejects.toMatchObject(problem("stock.alert_rule_locked"));
    await expect(
      api.updateAlertRule("lot_expiring", { enabled: true, priority: null, threshold: 100_000 }),
    ).rejects.toMatchObject(problem("validation_failed", "threshold"));
  });

  it("desligar tira o tipo da central; a prioridade escolhida muda a ordem e a gravidade", async () => {
    const api = createStockMock(admin());
    const before = (await api.alerts({ unitId })).items;
    const kind = before.find((a) => !C.STOCK_ALERT_RULE_CATALOG[a.kind].locked && a.priority !== "critical")?.kind;
    expect(kind).toBeDefined();
    expect(C.STOCK_ALERT_RULE_CATALOG[kind!].notificationRoutine).toBeNull();

    const saved = await api.updateAlertRule(kind!, { enabled: true, priority: "critical", threshold: null });
    expect(saved).toMatchObject({ priority: "critical", customPriority: true, updatedBy: admin().user.name });
    const raised = (await api.alerts({ unitId })).items.filter((a) => a.kind === kind);
    expect(raised.every((a) => a.priority === "critical" && a.severity === "critical")).toBe(true);
    const ranks = (await api.alerts({ unitId })).items.map((a) =>
      ["critical", "high", "medium", "info"].indexOf(a.priority),
    );
    expect(ranks).toEqual([...ranks].sort((x, y) => x - y));

    await api.updateAlertRule(kind!, { enabled: false, priority: null, threshold: null });
    expect((await api.alerts({ unitId })).items.some((a) => a.kind === kind)).toBe(false);
    expect((await api.alertRules()).items.find((r) => r.kind === kind)).toMatchObject({
      enabled: false,
      customPriority: false,
    });
  });
});

describe("rotinas", () => {
  it("o gestor roda o período atual uma vez; a segunda dá stock.routine_done", async () => {
    const api = createStockMock(admin());
    const list = await api.routines();
    expect(list.items.map((r) => r.routine)).toEqual([...C.STOCK_ROUTINES]);
    const expiry = list.items.find((r) => r.routine === "daily_expiry")!;
    expect(expiry).toMatchObject({ currentPeriodKey: "2026-11-13", due: true, lastRun: null, canReprocess: true });
    expect(list.items.find((r) => r.routine === "monthly_losses_report")?.currentPeriodKey).toBe("2026-10");
    expect(list.items.find((r) => r.routine === "weekly_stock_report")?.currentPeriodKey).toBe("2026-W46");

    const run = await api.runRoutine("daily_expiry");
    expect(run).toMatchObject({
      status: "succeeded",
      attempt: 1,
      periodKey: "2026-11-13",
      requestedBy: admin().user.name,
    });
    expect(run.units?.map((u) => u.unitId)).toContain(unitId);
    await expect(api.runRoutine("daily_expiry")).rejects.toMatchObject(problem("stock.routine_done"));
    expect((await api.routines()).items.find((r) => r.routine === "daily_expiry")?.canReprocess).toBe(false);
    expect((await api.routineRuns({ routine: "daily_expiry" })).items).toHaveLength(1);

    await expect(createStockMock(manager()).runRoutine("daily_integrity")).rejects.toMatchObject(
      problem("access.forbidden"),
    );
  });

  it("antes das 6h a rotina do dia ainda não pode rodar", async () => {
    suppliesMockControls.now = "2026-11-13T08:00:00Z"; // 5h em Maceió
    await expect(createStockMock(admin()).runRoutine("daily_expiry")).rejects.toMatchObject(
      problem("stock.routine_not_due"),
    );
  });

  it("o resumo do dia sai das rotinas concluídas hoje e diz quais faltam", async () => {
    const api = createStockMock(admin());
    expect(await api.dailySummary({ unitId })).toMatchObject({ date: null, text: null, items: [] });
    await api.runRoutine("daily_critical_stock");
    await api.runRoutine("daily_expiry");
    const summary = await api.dailySummary({ unitId });
    expect(summary.date).toBe("2026-11-13");
    expect(summary.items.map((i) => i.key)).toEqual(["criticalStock", "expiring30Doses"]);
    expect(summary.missing).toEqual(
      expect.arrayContaining(["daily_purchase_suggestions", "daily_transfer_suggestions", "daily_integrity"]),
    );
    expect(summary.text).toMatch(/^Estoque /);
  });
});

describe("relatórios programados", () => {
  it("o relatório semanal sai da rotina, com o total e o CSV", async () => {
    const api = createStockMock(admin());
    const run = await api.runRoutine("weekly_stock_report");
    expect(run.reportId).not.toBeNull();
    const page = await api.scheduledReports({});
    expect(page.items).toEqual([
      expect.objectContaining({ id: run.reportId, kind: "weekly_stock", periodKey: "2026-W46" }),
    ]);
    const report = await api.scheduledReport(run.reportId!);
    expect(report.rowCount).toBeGreaterThan(0);
    expect(report.costsHidden).toBe(false);
    expect(report.columns.some((c) => c.key === "stockValue")).toBe(true);
    expect(report.totals?.onHand).toBe(report.rows.reduce((n, r) => n + Number(r.onHand ?? 0), 0));

    const file = await api.exportScheduledReport(run.reportId!);
    expect(file.fileName).toBe("weekly_stock-2026-W46.csv");
    const lines = await csv(file.blob);
    expect(lines[0]).toContain('"Unidade";"Vacina"');
    expect(lines.at(-1)).toMatch(/^"Total"/);
    expect(lines).toHaveLength(report.rowCount + 2);
  });

  it("sem custos: rentabilidade e fornecedores somem e o valor em estoque fica de fora", async () => {
    const api = createStockMock(admin());
    const weekly = await api.runRoutine("weekly_stock_report");
    const suppliers = await api.runRoutine("monthly_suppliers_report");

    const vaccinator = createStockMock(aplicador());
    const kinds = (await vaccinator.scheduledReports({})).items.map((r) => r.kind);
    expect(kinds).toEqual(["weekly_stock"]);
    const report = await vaccinator.scheduledReport(weekly.reportId!);
    expect(report.costsHidden).toBe(true);
    expect(report.columns.some((c) => c.cost)).toBe(false);
    expect(report.rows.every((r) => !("stockValue" in r))).toBe(true);
    await expect(vaccinator.scheduledReport(suppliers.reportId!)).rejects.toMatchObject(problem("resource.not_found"));
    await expect(vaccinator.exportScheduledReport(weekly.reportId!)).rejects.toMatchObject(problem("access.forbidden"));
  });
});

describe("histórico das movimentações", () => {
  it("cada movimento com o saldo do lote antes e depois, os mais novos primeiro", async () => {
    const api = createStockMock(admin());
    const page = await api.auditMovements({ unitId, from: "2026-01-01", to: "2026-11-13", limit: 100 });
    expect(page.items.length).toBeGreaterThan(0);
    for (const m of page.items) {
      expect(m.after.onHand - m.before.onHand).toBe(m.onHandDelta);
      expect(m.after.available).toBe(m.after.onHand - m.after.reserved - m.after.blocked);
    }
    const times = page.items.map((m) => m.recordedAt);
    expect(times).toEqual([...times].sort().reverse());
    const receipt = page.items.find((m) => m.document?.type === "receipt");
    expect(receipt?.document?.label).toMatch(/^NF /);

    const losses = await api.auditMovements({ unitId, from: "2026-01-01", to: "2026-11-13", kind: "loss" });
    expect(losses.items.every((m) => m.kind === "loss")).toBe(true);
  });

  it("período invertido ou longo demais é recusado; o CSV pede reports.export", async () => {
    const api = createStockMock(admin());
    await expect(api.auditMovements({ from: "2026-11-13", to: "2026-11-01" })).rejects.toMatchObject({
      problem: { code: "validation_failed" },
    });
    await expect(api.auditMovements({ from: "2025-01-01", to: "2026-11-13" })).rejects.toMatchObject(
      problem("validation_failed", "from"),
    );
    const file = await api.exportAuditMovements({ unitId, from: "2026-01-01", to: "2026-11-13" });
    expect(file.fileName).toBe("historico-estoque-2026-01-01-a-2026-11-13.csv");
    expect((await csv(file.blob))[0]).toContain('"Físico antes";"Físico depois"');
    await expect(
      createStockMock(aplicador()).exportAuditMovements({ from: "2026-01-01", to: "2026-11-13" }),
    ).rejects.toMatchObject(problem("access.forbidden"));
  });
});
