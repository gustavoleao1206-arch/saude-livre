// API fictícia da inteligência do estoque e das cotações (ADR-0045 etapa 3; 0.53.0): as mesmas regras da API real
// (apps/api/test/supplies/stock-intelligence.e2e.test.ts e purchase-quotes.e2e.test.ts), sobre a massa sintética de
// src/mocks/supplies (MCZ-01 ativa; MCZ-01 e ARA-01 do mesmo CNPJ; histórico sintético de saídas por perfil).
import { beforeEach, describe, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { quoteCsv } from "@/features/purchases/quotes-data";
import { getMockSession } from "@/mocks/session";
import { getCommerceStore } from "@/mocks/commerce/store";
import { createPurchaseQuotesMock } from "@/mocks/supplies/purchase-quotes";
import { createStockMock } from "@/mocks/supplies/stock";
import { ensureLot, getStockState, post } from "@/mocks/supplies/stock-state";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { admin, manager, unitId } from "./fixtures";

const aplicador = () => getMockSession("aplicador");
const activeVaccines = () =>
  getSuppliesStore(admin())
    .vaccines.filter((v) => v.status === "active")
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
const problem = (code: C.ProblemCode, path?: string) => ({
  problem: path ? { code, errors: [expect.objectContaining({ path })] } : { code },
});

beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});

describe("mínimo sugerido", () => {
  it("perfis do histórico: calcula com o prazo informado, pede histórico ou prazo, e não grava nada", async () => {
    const api = createStockMock(admin());
    const before = structuredClone(getStockState(admin()).minimums);
    const [hepatite, influenza, triplice] = activeVaccines();
    const semPrazo = await api.minimumSuggestions({ unitId });
    expect(semPrazo).toMatchObject({
      serviceLevel: "95",
      z: 1.65,
      cycleDays: 30,
      capacityKnown: false,
      canApply: true,
    });
    expect(semPrazo.items.find((i) => i.vaccineId === triplice!.id)?.state).toBe("insufficient_history");

    const r = await api.minimumSuggestions({ unitId, leadTimeDays: 10, leadTimeOverride: "true", serviceLevel: "99" });
    expect(r.z).toBe(2.33);
    expect(r.items.map((i) => i.vaccineName)).toEqual(
      [...r.items.map((i) => i.vaccineName)].sort((a, b) => a.localeCompare(b, "pt-BR")),
    );
    for (const v of [hepatite!, influenza!]) {
      const item = r.items.find((i) => i.vaccineId === v.id)!;
      expect(item.state).toBe("ok");
      expect(item.inputs).toMatchObject({ historyDays: 90, leadTimeUsed: 10, leadTimeSource: "informed" });
      const mean = item.inputs.outflow / item.inputs.historyDays;
      const s = item.suggested!;
      // Ponto de pedido = consumo no prazo + segurança; o máximo soma o ciclo (sem o limite da validade).
      expect(s.minimum).toBe(Math.ceil(mean * 10 - 1e-9) + s.safety);
      if (!s.cappedByShelfLife) expect(s.maximum).toBe(s.minimum + Math.ceil(mean * 30 - 1e-9));
      expect(s.ideal).toBeGreaterThanOrEqual(s.minimum);
      expect(s.ideal).toBeLessThanOrEqual(s.maximum);
    }
    const curta = r.items.find((i) => i.vaccineId === triplice!.id)!;
    expect(curta).toMatchObject({ state: "insufficient_history", suggested: null });
    expect(curta.inputs.historyDays).toBeLessThan(C.STOCK_PLANNING_RULES.minHistoryDays);
    expect(getStockState(admin()).minimums).toEqual(before);

    await expect(api.minimumSuggestions({ unitId, cycleDays: 200 })).rejects.toMatchObject(
      problem("validation_failed", "cycleDays"),
    );
  });
});

describe("sugestão de transferência", () => {
  it("a sobra de outra unidade do mesmo CNPJ cobre a falta, pelo FEFO, sem criar nada", async () => {
    const s = admin();
    const supplies = getSuppliesStore(s);
    const db = getStockState(s);
    const api = createStockMock(s);
    const [hepatite] = activeVaccines();
    const ara = s.units.find((u) => u.code === "ARA-01")!;
    const product = supplies.products.find((p) => p.vaccineId === hepatite!.id && p.status === "active")!;
    const lot = ensureLot(db, supplies, { productId: product.id, lotNumber: "SOBRA-ARA", expiresOn: "2028-06-30" });
    post(db, s, { unitId: ara.id, lot, kind: "opening", onHandDelta: 500 });
    await api.updateMinimums({ unitId, minimums: [{ vaccineId: hepatite!.id, minDoses: 1000 }] });
    const movements = db.movements.length;

    const r = await api.transferSuggestions({ vaccineId: hepatite!.id });
    expect(r).toMatchObject({ horizonDays: 30, crossEntityEnabled: false, financial: true });
    const item = r.items.find((i) => i.to.unitId === unitId && i.from.unitId === ara.id)!;
    expect(item.crossEntity).toBe(false);
    expect(item.doses).toBe(item.lots.reduce((n, l) => n + l.doses, 0));
    expect(item.doses).toBeLessThanOrEqual(Math.min(item.to.shortage, item.from.surplus));
    expect(item.lots.map((l) => l.lotNumber)).toContain("SOBRA-ARA");
    expect(item.lots.every((l) => l.daysToExpiry >= C.STOCK_PLANNING_RULES.transferMinDaysToExpiry)).toBe(true);
    expect(item.reasons.length).toBeGreaterThan(0);
    expect(item).toMatchObject({ canRequest: true, canDispatch: true });
    // Outro CNPJ nunca entra (o repasse está desligado): REC, JPA e NAT só contam como pulados.
    expect(r.items.every((i) => !i.crossEntity)).toBe(true);
    expect(db.movements.length).toBe(movements);

    expect((await api.transferSuggestions({ toUnitId: ara.id, vaccineId: hepatite!.id })).items).toEqual([]);
    await expect(api.transferSuggestions({ toUnitId: crypto.randomUUID() })).rejects.toMatchObject(
      problem("validation_failed", "toUnitId"),
    );
    // Sem `stock.costs.read`, nada de valor.
    const semCusto = await createStockMock(aplicador()).transferSuggestions({ vaccineId: hepatite!.id });
    expect(semCusto.financial).toBe(false);
    expect(semCusto.items.every((i) => i.avoidedPurchase === null)).toBe(true);
  });
});

describe("comparativo de fornecedores", () => {
  it("pelos recebimentos fictícios, com custo mínimo, médio e máximo; o Aplicador não vê", async () => {
    const r = await createStockMock(admin()).supplierComparison({ months: 24 });
    expect(r.vaccines.length).toBeGreaterThan(0);
    for (const v of r.vaccines)
      for (const o of v.suppliers) {
        expect(Number(o.minCost)).toBeLessThanOrEqual(Number(o.averageCost));
        expect(Number(o.averageCost)).toBeLessThanOrEqual(Number(o.maxCost));
        if (v.suppliers.length < 2) expect(o.bestIn).toEqual([]);
      }
    await expect(createStockMock(aplicador()).supplierComparison({})).rejects.toMatchObject(
      problem("access.forbidden"),
    );
  });
});

describe("parâmetros do CNPJ, rentabilidade e curva ABC", () => {
  it("só a gestão de preços da rede grava, com versão; a rentabilidade usa os parâmetros e não muda preço", async () => {
    const api = createStockMock(admin());
    const prices = getCommerceStore(admin()).prices.length;
    const list = await api.marginSettings();
    expect(list.canManage).toBe(true);
    const entity = admin().units[0]!.legalEntityId;
    expect(list.items.find((i) => i.legalEntityId === entity)?.settings).toBeNull();

    await expect(api.abc({ criterion: "contribution" })).rejects.toMatchObject(
      problem("validation_failed", "criterion"),
    );
    const body = { taxPct: "10", commissionPct: "5", targetMarginPct: "40", minimumMarginPct: "30" };
    const saved = await api.updateMarginSettings(entity, body);
    expect(saved.settings).toMatchObject({
      taxPct: "10.00",
      commissionPct: "5.00",
      otherVariablePct: "0.00",
      version: 1,
    });
    await expect(api.updateMarginSettings(entity, body)).rejects.toMatchObject(problem("resource.version_conflict"));
    await expect(api.updateMarginSettings(crypto.randomUUID(), body)).rejects.toMatchObject(
      problem("resource.not_found"),
    );
    expect(manager().networkPermissions).not.toContain("sales.prices.manage");
    await expect(
      createStockMock(manager()).updateMarginSettings(entity, { ...body, version: 1 }),
    ).rejects.toMatchObject(problem("access.forbidden"));

    const p = await api.profitability({ unitId });
    expect(p.consolidated).toBe(false);
    for (const row of p.rows) {
      if (row.price === null) expect(row.alerts).toContain("no_price");
      const cost = row.averageCost ?? row.lastCost;
      if (row.price !== null && cost !== null) {
        const sim = C.simulatePrice({
          costPerDose: cost,
          taxPct: "10",
          commissionPct: "5",
          otherPct: "0",
          targetMarginPct: "40",
          minimumMarginPct: "30",
          cardFeePct: { debit: null, credit: null, installment: null },
          currentPrice: row.price,
          discountPct: "0",
        });
        expect(row.contributionMarginPct).toBe(sim.currentMargin.cash);
        expect(row.targetPrice).toBe(sim.recommended.cash);
      }
    }
    expect(p.notes.some((n) => n.includes("estimativas"))).toBe(true);
    expect(getCommerceStore(admin()).prices.length).toBe(prices);

    // Consolidado: a REC e as outras do segundo CNPJ não têm parâmetros (nota e contribuição vazia).
    const todas = await api.profitability({});
    expect(todas.consolidated).toBe(true);
    expect(todas.notes.some((n) => n.startsWith("Sem tributos"))).toBe(true);
    expect(todas.rows.every((r) => r.contributionMarginPct === null)).toBe(true);
  });

  it("curva ABC: dinheiro com custos, doses sem; classes A/B/C pelo acumulado", async () => {
    const api = createStockMock(admin());
    const capital = await api.abc({ unitId, criterion: "capital" });
    expect(capital.money).toBe(true);
    const sum = capital.rows.reduce((n, r) => n + C.moneyToCents(r.value), 0n);
    expect(capital.total).toBe(C.centsToMoney(sum));
    expect(capital.rows.map((r) => r.rank)).toEqual(capital.rows.map((_, i) => i + 1));
    if (capital.rows.length > 0) expect(capital.rows[0]!.abcClass).toBe("A");
    expect(capital.classes.reduce((n, c) => n + c.count, 0)).toBe(capital.rows.length);

    expect((await createStockMock(aplicador()).abc({ unitId, criterion: "applied" })).money).toBe(false);
    await expect(createStockMock(aplicador()).abc({ unitId, criterion: "capital" })).rejects.toMatchObject(
      problem("access.forbidden"),
    );
  });
});

describe("cotações de compra", () => {
  const setup = async () => {
    const s = admin();
    const supplies = getSuppliesStore(s);
    const [p1, p2] = supplies.products.filter((p) => p.status === "active");
    const [s1, s2, s3] = supplies.suppliers.filter((x) => x.status === "active");
    const api = createPurchaseQuotesMock(s);
    const q = await api.create({
      unitId,
      title: "Reposição sintética",
      respondBy: "2026-11-20",
      items: [
        { productId: p1!.id, packs: 2 },
        { productId: p2!.id, packs: 1 },
      ],
      supplierIds: [s1!.id, s2!.id, s3!.id],
    });
    return { api, q, s1: s1!.id, s2: s2!.id, s3: s3!.id, i1: q.items[0]!.id, i2: q.items[1]!.id };
  };

  it("propostas, comparação e os rascunhos dos pedidos; fechada, nada muda", async () => {
    const { api, q: created, s1, s2, s3, i1, i2 } = await setup();
    expect(created).toMatchObject({ number: 1, status: "open", version: 1 });
    expect(created.comparison).toEqual({
      cheapestCompleteSupplierId: null,
      cheapestCompleteTotal: null,
      bestCombinationTotal: null,
      unquotedItems: 2,
    });
    let q = await api.registerResponse(created.id, s1, {
      version: 1,
      status: "responded",
      prices: [
        { itemId: i1, packPrice: "100.00" },
        { itemId: i2, packPrice: "50.00" },
      ],
      freight: "20.00",
      leadTimeDays: 5,
      paymentTerms: "30 dias",
    });
    q = await api.registerResponse(q.id, s2, {
      version: q.version,
      status: "responded",
      prices: [{ itemId: i1, packPrice: "90.00" }],
    });
    q = await api.registerResponse(q.id, s3, { version: q.version, status: "declined", notes: "Sem estoque" });
    expect(q.version).toBe(4);
    expect(q.suppliers.find((x) => x.supplierId === s1)).toMatchObject({ itemsTotal: "250.00", total: "270.00" });
    expect(q.items[0]).toMatchObject({ bestPackPrice: "90.0000", bestSupplierIds: [s2] });
    expect(q.comparison).toEqual({
      cheapestCompleteSupplierId: s1,
      cheapestCompleteTotal: "270.00",
      bestCombinationTotal: "250.00",
      unquotedItems: 0,
    });
    await expect(
      api.placeOrders(q.id, { version: q.version, selections: [{ itemId: i2, supplierId: s2 }] }),
    ).rejects.toMatchObject(problem("validation_failed", "selections.0.supplierId"));

    const orders = getSuppliesStore(admin()).orders.length;
    const result = await api.placeOrders(q.id, {
      version: q.version,
      selections: [
        { itemId: i1, supplierId: s2 },
        { itemId: i2, supplierId: s1 },
      ],
    });
    expect(result.quote).toMatchObject({ status: "ordered", version: 5 });
    expect(result.orders).toHaveLength(2);
    expect(result.quote.orders.map((o) => o.status)).toEqual(["draft", "draft"]);
    const store = getSuppliesStore(admin());
    expect(store.orders.length).toBe(orders + 2);
    const deF1 = store.orders.find((o) => o.id === result.orders.find((x) => x.supplierId === s1)!.id)!;
    expect(deF1).toMatchObject({ status: "draft", total: "50.00", expectedOn: "2026-11-18" });
    expect(deF1.notes).toBe("Gerado da cotação 1. Frete da proposta: R$ 20.00. Pagamento: 30 dias.");

    await expect(api.registerResponse(q.id, s3, { version: 5, status: "declined" })).rejects.toMatchObject(
      problem("purchase_quote.closed"),
    );
    const page = await api.list({ status: "ordered" });
    expect(page.items).toEqual([
      expect.objectContaining({ id: q.id, itemCount: 2, supplierCount: 3, respondedCount: 3 }),
    ]);
  });

  it("proposta vencida, cancelamento, prazo no passado e permissão", async () => {
    const { api, q, s1, i1 } = await setup();
    const vencida = await api.registerResponse(q.id, s1, {
      version: 1,
      status: "responded",
      prices: [{ itemId: i1, packPrice: "100.00" }],
      validUntil: "2026-11-12",
    });
    expect(vencida.suppliers.find((x) => x.supplierId === s1)?.expired).toBe(true);
    expect(vencida.comparison.bestCombinationTotal).toBeNull();
    await expect(
      api.placeOrders(q.id, { version: 2, selections: [{ itemId: i1, supplierId: s1 }] }),
    ).rejects.toMatchObject(problem("validation_failed", "selections.0.supplierId"));
    await expect(api.cancel(q.id, { version: 1, reason: "Duplicada" })).rejects.toMatchObject(
      problem("resource.version_conflict"),
    );
    expect(await api.cancel(q.id, { version: 2, reason: "Duplicada" })).toMatchObject({
      status: "cancelled",
      cancelled: { reason: "Duplicada" },
    });
    await expect(api.cancel(q.id, { version: 3, reason: "De novo" })).rejects.toMatchObject(
      problem("purchase_quote.closed"),
    );
    await expect(
      api.create({
        unitId,
        respondBy: "2026-11-01",
        items: [{ productId: q.items[0]!.productId, packs: 1 }],
        supplierIds: [s1],
      }),
    ).rejects.toMatchObject(problem("validation_failed", "respondBy"));
    await expect(createPurchaseQuotesMock(aplicador()).list({})).rejects.toMatchObject(problem("access.forbidden"));
  });

  it("CSV para os fornecedores: separador do Excel em português, sem fórmula e sem preço", async () => {
    const { q } = await setup();
    const csv = quoteCsv({ ...q, title: '=HYPERLINK("x")' });
    expect(csv.startsWith("﻿")).toBe(true);
    const lines = csv.slice(1).trimEnd().split("\r\n");
    expect(lines[0]).toBe(`Cotação 1;"'=HYPERLINK(""x"")"`);
    expect(lines).toContain(
      "Item;Vacina;Apresentação;Fabricante;Doses por embalagem;Embalagens;Doses;Preço da embalagem (R$);Observações",
    );
    expect(lines.at(-1)!.split(";")).toHaveLength(9);
    expect(lines.at(-1)!.endsWith(";;")).toBe(true);
  });
});
