import type { PurchaseSuggestionList, SessionContext } from "@sl/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPurchaseSuggestionsData, draftDoses, suggestionDraft } from "./suggestions-data";

const UNIT = "019a0000-0000-7000-8000-000000000001";
const SUPPLIER = "019a0000-0000-7000-8000-000000000002";
const VACCINE = "019a0000-0000-7000-8000-000000000003";
const PRODUCT = "019a0000-0000-7000-8000-000000000004";
const OTHER = "019a0000-0000-7000-8000-000000000005";
const session = { activeUnitId: UNIT } as unknown as SessionContext;

const list: PurchaseSuggestionList = {
  coverageDays: 45,
  today: "2026-12-09",
  financial: false,
  items: [
    {
      vaccineId: VACCINE,
      vaccineName: "Influenza tetravalente",
      usedLast90Days: 90,
      coverageNeed: 45,
      scheduled: 10,
      pendingDoses: 5,
      minimum: 20,
      available: 30,
      openOrders: 10,
      incomingTransfers: 0,
      // (0.54.0) A perda por vencimento dos últimos 90 dias (só informação).
      expiryLoss: { doses: 0, percent: 0, warning: false },
      suggestedDoses: 40,
      outflow: { d30: 30, d60: 60, d90: 90, d365: 90 },
      historyDays: 120,
      history: "ok",
      dailyAverage: 1,
      lastYearSamePeriod: null,
      demand: 45,
      expiringBeforeUse: 0,
      usable: 30,
      transferable: 0,
      suggestedBeforeTransfers: 40,
      ruptureOn: null,
      ruptureRisk: false,
      buyBy: null,
      coverageAfterDays: null,
      supplier: null,
      leadTime: null,
      lastCostPerDose: null,
      estimatedCost: null,
      products: [
        {
          id: PRODUCT,
          tradeName: "Vacina Fictícia",
          manufacturer: "Laboratório Fictício",
          dosesPerPack: 10,
          suggestedPacks: 4,
        },
      ],
    },
  ],
};

describe("fachada da sugestão de compra (M14b)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("lê a sugestão da unidade com a cobertura pedida, o CSRF e a unidade ativa", async () => {
    const seen: Request[] = [];
    vi.stubGlobal("fetch", async (input: Request) => {
      seen.push(input.clone());
      return Response.json(list);
    });
    const res = await createPurchaseSuggestionsData(session).list({ unitId: UNIT, coverageDays: 45 });
    expect(res.items[0]).toMatchObject({ suggestedDoses: 40, products: [{ suggestedPacks: 4 }] });
    const url = new URL(seen[0]!.url);
    expect(url.pathname).toBe("/api/v1/purchase-suggestions");
    expect(Object.fromEntries(url.searchParams)).toEqual({ unitId: UNIT, coverageDays: "45" });
    expect(seen[0]!.headers.get("x-unit-id")).toBe(UNIT);
    expect(seen[0]!.headers.get("x-sl-requested-with")).toBe("fetch");
  });

  it("recusa antes da rede a cobertura fora de 7 a 180 dias, com a mensagem do contrato", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(createPurchaseSuggestionsData(session).list({ unitId: UNIT, coverageDays: 5 })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("o rascunho do pedido leva só as linhas com embalagem e passa pela validação do contrato", () => {
    const draft = suggestionDraft({
      unitId: UNIT,
      supplierId: SUPPLIER,
      lines: [
        { productId: PRODUCT, packs: 4, packPrice: "350.00" },
        { productId: OTHER, packs: 0, packPrice: "10.00" },
      ],
    });
    expect(draft).toEqual({
      unitId: UNIT,
      supplierId: SUPPLIER,
      notes: null,
      expectedOn: null,
      items: [{ productId: PRODUCT, packs: 4, packPrice: "350.00" }],
    });
    // Sem nenhuma embalagem, sem fornecedor ou com a apresentação repetida: o contrato recusa antes da rede.
    expect(() =>
      suggestionDraft({
        unitId: UNIT,
        supplierId: SUPPLIER,
        lines: [{ productId: OTHER, packs: 0, packPrice: "1.00" }],
      }),
    ).toThrow();
    expect(() =>
      suggestionDraft({ unitId: UNIT, supplierId: "", lines: [{ productId: PRODUCT, packs: 1, packPrice: "1.00" }] }),
    ).toThrow();
    expect(() =>
      suggestionDraft({
        unitId: UNIT,
        supplierId: SUPPLIER,
        lines: [
          { productId: PRODUCT, packs: 1, packPrice: "1.00" },
          { productId: PRODUCT, packs: 2, packPrice: "1.00" },
        ],
      }),
    ).toThrow();
  });

  it("doses do rascunho: embalagens × doses por embalagem", () => {
    expect(draftDoses(4, 10)).toBe(40);
    expect(draftDoses(-1, 10)).toBe(0);
  });
});
