// API fictícia do cadastro pendente do saldo inicial (0.57.0, ADR-0045): as mesmas regras da API real
// (apps/api/src/modules/stock/stock-ops.service.ts, stock-pending.service.ts, inventories.service.ts e a central) sobre a
// massa sintética de src/mocks/supplies. A unidade de demonstração que não é a ativa está em implantação (nenhum
// movimento): é nela que o saldo inicial cabe. Quem aprova é outra pessoa (aqui, um segundo administrador sintético).
import { beforeEach, describe, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { alertHref } from "@/features/stock/center/alert-href";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, supplyId, suppliesMockControls } from "@/mocks/supplies/store";
import { admin } from "./fixtures";

const problem = (code: C.ProblemCode, path?: string) => ({
  problem: path ? { code, errors: [expect.objectContaining({ path })] } : { code },
});
/** Outra pessoa com as mesmas permissões (para aprovar o que o administrador pediu). */
const otherAdmin = (): C.SessionContext => {
  const s = admin();
  return { ...s, user: { ...s.user, id: supplyId(998), name: "Segunda pessoa sintética" } };
};
const influenza = supplyId(1),
  hepatiteB = supplyId(2),
  inactive = supplyId(4),
  influenzaProduct = supplyId(101),
  hepatiteBProduct = supplyId(102);
const other = () => admin().units.find((u) => u.id !== admin().activeUnitId)!.id;

beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});

async function openWithPending() {
  const api = createStockMock(admin()),
    approver = createStockMock(otherAdmin());
  const r = await api.requestOpening({
    unitId: other(),
    reason: "Implantação do estoque (carga sintética)",
    lines: [
      { productId: hepatiteBProduct, lotNumber: "HB-1", expiresOn: "2027-06-30", doses: 5, unitCostPerDose: "20.00" },
    ],
    pendingLines: [
      {
        vaccineId: influenza,
        sourceDescription: "Influenza adulto",
        legacyCode: "ANT-101",
        lotNumber: "FLU-77",
        expiresOn: "2027-05-31",
        doses: 3,
        unitCostPerDose: "169.00",
      },
      { vaccineId: influenza, sourceDescription: "Influenza infantil", legacyCode: "ANT-102", doses: 2 },
      { vaccineId: hepatiteB, sourceDescription: "Hepatite B (caixa antiga)", doses: 9, unitCostPerDose: "39.90" },
    ],
  });
  const approved = await approver.approveRequest(r.id, {});
  return { api, approver, request: r, approved };
}

describe("saldo inicial com cadastro pendente", () => {
  it("o pedido mostra as linhas pendentes; a aprovação de outra pessoa cria os registros, sem lote inventado", async () => {
    const { api, request, approved } = await openWithPending();
    expect(
      request.pendingLines.map((l) => [l.vaccine.name, l.sourceDescription, l.lotNumber, l.pendingItemId]),
    ).toEqual([
      ["Influenza sintética", "Influenza adulto", "FLU-77", null],
      ["Influenza sintética", "Influenza infantil", null, null],
      ["Hepatite B sintética", "Hepatite B (caixa antiga)", null, null],
    ]);
    expect(approved.pendingLines.every((l) => l.pendingItemId !== null)).toBe(true);
    const page = await api.pendingItems({ unitId: other() });
    expect(page.totalDosesRemaining).toBe(14);
    expect(page.items.map((i) => [i.sourceDescription, i.dosesRemaining, i.status, i.unitCostPerDose])).toEqual([
      ["Hepatite B (caixa antiga)", 9, "open", "39.9000"],
      ["Influenza infantil", 2, "open", null],
      ["Influenza adulto", 3, "open", "169.0000"],
    ]);
    // Só a linha completa virou lote.
    const lots = await api.balances({ unitId: other() });
    expect(lots.items.map((b) => b.lot.lotNumber)).toEqual(["HB-1"]);
    const detail = await api.pendingItem(page.items[2]!.id);
    expect(detail.movements).toEqual([
      expect.objectContaining({ kind: "opening", dosesDelta: 3, lot: null, requestId: request.id }),
    ]);
  });

  it("recusa vacina inativa, linha repetida, pedido vazio e quem pediu não aprova", async () => {
    const api = createStockMock(admin());
    const body = (pendingLines: C.StockOpeningRequest["pendingLines"]) => ({
      unitId: other(),
      reason: "Implantação do estoque",
      pendingLines,
    });
    await expect(api.requestOpening(body([]))).rejects.toMatchObject(problem("validation_failed", "lines"));
    await expect(
      api.requestOpening(body([{ vaccineId: inactive, sourceDescription: "Antiga", doses: 1 }])),
    ).rejects.toMatchObject(problem("validation_failed", "pendingLines.0.vaccineId"));
    await expect(
      api.requestOpening(
        body([
          { vaccineId: influenza, sourceDescription: "Influenza", doses: 1 },
          { vaccineId: influenza, sourceDescription: "influenza", doses: 2 },
        ]),
      ),
    ).rejects.toMatchObject(problem("validation_failed", "pendingLines.1.sourceDescription"));
    const r = await api.requestOpening(body([{ vaccineId: influenza, sourceDescription: "Influenza", doses: 1 }]));
    await expect(api.approveRequest(r.id, {})).rejects.toMatchObject(problem("stock.self_approval"));
  });

  it("no físico e no valor, fora do disponível; alerta crítico por vacina; conta no resumo do dia", async () => {
    const { api } = await openWithPending();
    const center = await api.center({ unitId: other() });
    const row = (vaccineId: string) => center.rows.find((r) => r.vaccineId === vaccineId)!;
    expect(row(influenza)).toMatchObject({ physical: 5, available: 0, pendingRegistration: 5 });
    expect(row(influenza).flags).toContain("registration_pending");
    expect(row(influenza).money).toMatchObject({ costValue: "507.00", unknownCostDoses: 2 });
    expect(row(hepatiteB)).toMatchObject({ physical: 14, available: 5, pendingRegistration: 9 });
    expect(center.kpis.quantity.pendingRegistration).toBe(14);

    const alerts = (await api.alerts({ unitId: other() })).items.filter((a) => a.kind === "registration_pending");
    expect(alerts.map((a) => [a.vaccineId, a.priority])).toEqual([
      [influenza, "critical"],
      [hepatiteB, "critical"],
    ]);
    expect(alerts[0]!.message).toContain("5 doses com cadastro pendente");
    // O alerta abre a lista dos pendentes da vacina na unidade dele (não na unidade ativa).
    expect(alertHref(alerts[0]!)).toBe(`/estoque/cadastro-pendente?vacina=${influenza}&unidade=${other()}`);

    await api.runRoutine("daily_integrity");
    const summary = await api.dailySummary({ unitId: other() });
    expect(summary.items.find((i) => i.key === "registrationPending")?.value).toBe(14);
  });
});

describe("completar o cadastro pendente", () => {
  it("apresentação da mesma vacina, doses até as pendentes, um pedido por vez, aprovado por outra pessoa", async () => {
    const { api, approver } = await openWithPending();
    const adulto = (await api.pendingItems({ unitId: other() })).items.find(
      (i) => i.sourceDescription === "Influenza adulto",
    )!;
    const line = (over: Partial<C.StockPendingCompletionRequest["lines"][number]> = {}) => ({
      productId: influenzaProduct,
      lotNumber: "FLU-77",
      expiresOn: "2027-05-31",
      doses: 2,
      ...over,
    });
    await expect(
      api.requestPendingCompletion(adulto.id, { reason: "Conferido", lines: [line({ productId: hepatiteBProduct })] }),
    ).rejects.toMatchObject(problem("validation_failed", "lines.0.productId"));
    await expect(
      api.requestPendingCompletion(adulto.id, { reason: "Conferido", lines: [line({ doses: 4 })] }),
    ).rejects.toMatchObject(problem("stock.pending_doses_exceeded"));

    const req = await api.requestPendingCompletion(adulto.id, { reason: "Conferido", lines: [line()] });
    expect(req).toMatchObject({ kind: "pending_completion", status: "pending", pendingItem: { dosesRemaining: 3 } });
    expect((await api.pendingItem(adulto.id)).pendingRequestId).toBe(req.id);
    await expect(
      api.requestPendingCompletion(adulto.id, { reason: "De novo", lines: [line({ doses: 1 })] }),
    ).rejects.toMatchObject(problem("stock.pending_completion_open"));
    await expect(api.approveRequest(req.id, {})).rejects.toMatchObject(problem("stock.self_approval"));
    await approver.approveRequest(req.id, {});

    const flu = (await api.balances({ unitId: other() })).items.find((b) => b.lot.lotNumber === "FLU-77")!;
    expect(flu).toMatchObject({ onHand: 2, available: 2, blocked: 0 });
    const after = await api.pendingItem(adulto.id);
    expect(after).toMatchObject({ dosesRemaining: 1, status: "open", pendingRequestId: null });
    expect(after.movements.map((m) => [m.kind, m.dosesDelta, m.lot?.lotNumber ?? null])).toEqual([
      ["opening", 3, null],
      ["completion", -2, "FLU-77"],
    ]);

    // A última dose com validade já passada: o lote entra bloqueado como vencido e o registro se completa.
    const last = await api.requestPendingCompletion(adulto.id, {
      reason: "Última dose",
      lines: [line({ lotNumber: "FLU-OLD", expiresOn: "2026-11-01", doses: 1 })],
    });
    await approver.approveRequest(last.id, {});
    const old = (await api.balances({ unitId: other() })).items.find((b) => b.lot.lotNumber === "FLU-OLD")!;
    expect(old).toMatchObject({ onHand: 1, available: 0, blocked: 1 });
    expect((await api.pendingItem(adulto.id)).status).toBe("completed");
    await expect(
      api.requestPendingCompletion(adulto.id, { reason: "Nada", lines: [line({ doses: 1 })] }),
    ).rejects.toMatchObject(problem("stock.pending_item_closed"));
    expect((await api.pendingItems({ unitId: other(), status: "completed" })).items.map((i) => i.id)).toEqual([
      adulto.id,
    ]);
  });
});

describe("inventário", () => {
  it("conta o pendente às cegas; a aprovação de outra pessoa lança a diferença (zero encerra)", async () => {
    const { api, approver } = await openWithPending();
    const items = (await api.pendingItems({ unitId: other() })).items;
    const infantil = items.find((i) => i.sourceDescription === "Influenza infantil")!;
    const hb = items.find((i) => i.sourceDescription === "Hepatite B (caixa antiga)")!;
    // A unidade em implantação já tem um inventário aberto na massa sintética.
    const open = (await api.inventories({ unitId: other(), status: "open" })).items[0]!;
    let inv = await api.inventory(open.id);
    expect(inv.uncountedPendingItems).toBe(3);
    inv = await api.saveCounts(inv.id, {
      version: inv.version,
      counts: [
        { pendingItemId: infantil.id, countedDoses: 0 },
        { pendingItemId: hb.id, countedDoses: 10 },
      ],
    });
    expect(inv.uncountedPendingItems).toBe(1);
    expect(inv.pendingCounts.map((c) => [c.pendingItem.sourceDescription, c.countedDoses, c.expectedDoses])).toEqual([
      ["Influenza infantil", 0, null],
      ["Hepatite B (caixa antiga)", 10, null],
    ]);
    inv = await api.submitInventory(inv.id, { version: inv.version });
    await expect(api.approveInventory(inv.id, { version: inv.version })).rejects.toMatchObject(
      problem("stock.self_approval"),
    );
    const view = await approver.inventory(inv.id);
    expect(view.pendingCounts.map((c) => [c.expectedDoses, c.difference])).toEqual([
      [2, -2],
      [9, 1],
    ]);
    await approver.approveInventory(inv.id, { version: inv.version });
    expect(await api.pendingItem(infantil.id)).toMatchObject({ dosesRemaining: 0, status: "completed" });
    expect((await api.pendingItem(hb.id)).dosesRemaining).toBe(10);
  });
});
