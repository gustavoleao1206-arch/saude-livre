// API fictícia dos gráficos gerenciais e do assistente sem IA (ADR-0045 etapa 5, seções 44 e 45; 0.55.0): as mesmas
// regras da API real (apps/api/src/modules/stock/stock-insights.service.ts) sobre a massa sintética de src/mocks/supplies.
import { beforeEach, describe, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { admin, unitId } from "./fixtures";

const aplicador = () => getMockSession("aplicador");
const problem = (code: C.ProblemCode, path?: string) => ({
  problem: path ? { code, errors: [expect.objectContaining({ path })] } : { code },
});

beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});

describe("gráficos", () => {
  it("as séries mês a mês saem do razão e dos recebimentos; a previsão vem marcada como estimativa", async () => {
    const data = await createStockMock(admin()).insights({ unitId, months: "6" });
    expect(data.monthKeys).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
    expect(data.financial).toBe(true);
    expect(data.flows.at(-1)).toEqual({
      month: "2026-11",
      entries: 720,
      outflows: 2,
      byKind: { opening: 700, entry: 20, loss: -2 },
    });
    expect(data.stock.at(-1)).toEqual({
      month: "2026-11",
      doses: 718,
      value: "300.00",
      averageCost: "15.0000",
      dosesWithoutCost: 698,
    });
    expect(data.acquisition.at(-1)).toEqual({
      month: "2026-11",
      receipts: 2,
      doses: 20,
      averageCostPerDose: "15.0000",
    });
    expect(data.forecast).toMatchObject({ horizonDays: 30, method: C.STOCK_INSIGHT_FORECAST_METHOD });
    expect(data.forecast.method).toMatch(/^Estimativa/);
    expect(data.notes).toContain(
      "Lotes sem custo (sem nota nem custo no saldo inicial) ficam fora do valor e do custo médio.",
    );
  });

  it("sem stock.costs.read os valores ficam nulos; vacina desconhecida e período fora da lista são recusados", async () => {
    const data = await createStockMock(aplicador()).insights({});
    expect(data.financial).toBe(false);
    expect(data.stock.at(-1)).toMatchObject({ doses: 718, value: null, averageCost: null });
    expect(data.acquisition.every((a) => a.averageCostPerDose === null)).toBe(true);
    expect(data.notes).toContain(
      "Valores de custo só aparecem para quem vê os custos de todas as unidades da consulta.",
    );

    const api = createStockMock(admin());
    await expect(
      api.insights({ months: "12", vaccineId: "00000000-0000-7000-8000-000000000000" }),
    ).rejects.toMatchObject(problem("validation_failed", "vaccineId"));
    await expect(api.insights({ months: "7" as C.StockInsightsQuery["months"] })).rejects.toMatchObject(
      problem("validation_failed", "months"),
    );
  });
});

describe("assistente sem IA", () => {
  it("cada pergunta da lista responde com a fonte, o período, a unidade e a tela de origem", async () => {
    const api = createStockMock(admin());
    for (const q of C.STOCK_ASSISTANT_QUESTIONS) {
      const a = await api.assistantAnswer(q, { unitId });
      expect(a).toMatchObject({
        question: q,
        label: C.STOCK_ASSISTANT_CATALOG[q].label,
        source: C.STOCK_ASSISTANT_CATALOG[q].source,
        href: C.STOCK_ASSISTANT_CATALOG[q].href,
        units: [{ id: unitId, name: "Ponta Verde" }],
      });
      expect(a.period.label).not.toBe("");
      expect(a.rows.length).toBeLessThanOrEqual(C.STOCK_ASSISTANT_MAX_ROWS);
      for (const row of a.rows) expect(Object.keys(row).sort()).toEqual(a.columns.map((c) => c.key).sort());
      expect(a.columns.some((c) => /paciente|patient/i.test(`${c.key} ${c.label}`))).toBe(false);
    }
  });

  it("o investido em estoque conta o físico inteiro e diz quantas doses ficaram sem custo", async () => {
    const a = await createStockMock(admin()).assistantAnswer("stock_investment", { unitId });
    expect(a.answer).toBe("Investimento parcial de R$ 300,00. Faltam os custos de 698 doses das 718 doses no físico.");
    expect(a.notes).toEqual(["698 doses de lotes sem custo ficaram fora do valor."]);
    expect(a.columns.find((c) => c.key === "value")).toMatchObject({ type: "money", cost: true });
    // A vacina sem nenhuma dose com custo fica com o valor vazio, não com zero.
    expect(a.rows.map((r) => [r.doses, r.value])).toEqual([
      [320, "300.00"],
      [200, null],
      [198, null],
    ]);
  });

  it("pergunta de custo sem stock.costs.read é recusada; fora da lista também", async () => {
    const api = createStockMock(aplicador());
    await expect(api.assistantAnswer("stock_investment", {})).rejects.toMatchObject(problem("access.forbidden"));
    await expect(api.assistantAnswer("near_expiry", {})).resolves.toMatchObject({ question: "near_expiry" });
    await expect(api.assistantAnswer("compre_tudo" as C.StockAssistantQuestion, {})).rejects.toMatchObject(
      problem("validation_failed"),
    );
  });
});
