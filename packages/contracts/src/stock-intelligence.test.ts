import { describe, expect, it } from 'vitest';
import {
  abcOf,
  demandOf,
  PurchaseQuoteCreateRequestSchema,
  PurchaseQuoteResponseRequestSchema,
  ruptureDateOf,
  simulatePrice,
  StockMarginSettingsUpdateRequestSchema,
  stockLevelsOf,
  type PriceSimulationInput,
} from './index.js';

describe('demanda e ruptura (ADR-0045, etapa 3)', () => {
  it('a demanda é a maior entre a média e o comprometido, nunca a soma', () => {
    expect(demandOf(1, 30, 10)).toBe(30);
    expect(demandOf(0.2, 30, 10)).toBe(10);
    expect(demandOf(0, 30, 0)).toBe(0);
    expect(demandOf(1 / 3, 30, 0)).toBe(10); // 0,333… × 30 = 10 (sem o erro de ponto flutuante virar 11)
  });

  it('ruptura: o dia em que as doses acabam pela saída média; sem saída, nulo', () => {
    expect(ruptureDateOf('2026-12-09', 10, 2)).toBe('2026-12-14');
    expect(ruptureDateOf('2026-12-09', 0, 2)).toBe('2026-12-09');
    expect(ruptureDateOf('2026-12-09', 10, 0)).toBeNull();
  });
});

describe('mínimo, ponto de reposição, ideal e máximo sugeridos', () => {
  const base = {
    mean: 2,
    stdDev: 1,
    leadTimeDays: 9,
    leadTimeStdDev: 0,
    serviceLevel: '95' as const,
    cycleDays: 30,
    shelfLifeCap: null,
  };

  it('segurança = z × √(L × σ²); mínimo = μ × L + segurança; ideal e máximo pelo ciclo', () => {
    // z 1,65 × √(9 × 1) = 4,95 → 5; ponto = 18 + 5 = 23; ideal = 5 + 60 = 65; máximo = 23 + 60 = 83
    expect(stockLevelsOf(base)).toEqual({
      safety: 5,
      reorderPoint: 23,
      ideal: 65,
      maximum: 83,
      cappedByShelfLife: false,
    });
  });

  it('a variação do prazo de entrega entra na segurança', () => {
    // √(9 × 1 + 4 × 4) = 5 → 1,65 × 5 = 8,25 → 9
    expect(stockLevelsOf({ ...base, leadTimeStdDev: 2 }).safety).toBe(9);
  });

  it('o máximo não passa do que se usa antes de vencer, e mínimo ≤ ideal ≤ máximo', () => {
    const r = stockLevelsOf({ ...base, shelfLifeCap: 40 });
    expect(r.maximum).toBe(40);
    expect(r.ideal).toBe(40);
    expect(r.cappedByShelfLife).toBe(true);
    const tight = stockLevelsOf({ ...base, shelfLifeCap: 10 });
    expect(tight.maximum).toBe(tight.reorderPoint); // nunca abaixo do ponto de reposição
    expect(tight.ideal).toBe(tight.reorderPoint);
  });

  it('nível de serviço maior pede mais segurança', () => {
    expect(stockLevelsOf({ ...base, serviceLevel: '99' }).safety).toBeGreaterThan(stockLevelsOf(base).safety);
    expect(stockLevelsOf({ ...base, serviceLevel: '90' }).safety).toBeLessThan(stockLevelsOf(base).safety);
  });
});

describe('simulador de preço', () => {
  const input: PriceSimulationInput = {
    costPerDose: '100',
    taxPct: '10',
    commissionPct: '5',
    otherPct: '5',
    targetMarginPct: '30',
    minimumMarginPct: '10',
    cardFeePct: { debit: '2', credit: '3', installment: null },
    currentPrice: '250',
    discountPct: '10',
  };

  it('preço = custo ÷ (1 − percentuais), para cima no centavo', () => {
    const r = simulatePrice(input);
    expect(r.impossible).toBe(false);
    expect(r.minimumPrice).toBe('125.00'); // 100 ÷ 0,80
    expect(r.recommended.cash).toBe('200.00'); // 100 ÷ 0,50
    expect(r.recommended.debit).toBe('208.34'); // 100 ÷ 0,48 = 208,333… → 208,34
    expect(r.recommended.credit).toBe('212.77'); // 100 ÷ 0,47
    expect(r.recommended.installment).toBeNull(); // sem regra cadastrada
  });

  it('margem no preço atual, desconto máximo e margem com desconto', () => {
    const r = simulatePrice(input);
    // 250 − 100 − 20 % × 250 = 100 → 40 %
    expect(r.currentMargin.cash).toBe(40);
    expect(r.currentMargin.debit).toBe(38);
    // piso com 10 %: 100 ÷ 0,70 = 142,86 → desconto máximo (250 − 142,86) ÷ 250 = 42,85… → 42,8
    expect(r.maxDiscountPct).toBe(42.8);
    expect(r.discountedPrice).toBe('225.00');
    // 225 − 100 − 45 = 80 → 35,6 %
    expect(r.discountedMargin).toBe(35.6);
  });

  it('percentuais que somam 100 % ou mais: impossível', () => {
    const r = simulatePrice({ ...input, taxPct: '60', commissionPct: '30', otherPct: '10' });
    expect(r.impossible).toBe(true);
    expect(r.minimumPrice).toBeNull();
    expect(r.recommended.cash).toBeNull();
  });

  it('sem preço atual, sem margem atual nem desconto', () => {
    const r = simulatePrice({ ...input, currentPrice: null });
    expect(r.currentMargin.cash).toBeNull();
    expect(r.maxDiscountPct).toBeNull();
    expect(r.discountedPrice).toBeNull();
  });

  it('preço atual abaixo do piso: desconto máximo zero', () => {
    expect(simulatePrice({ ...input, currentPrice: '130' }).maxDiscountPct).toBe(0);
  });
});

describe('curva ABC', () => {
  it('classe pelo acumulado antes do item; o primeiro é sempre A; zero fica em C', () => {
    const r = abcOf([10, 70, 0, 15, 5]);
    expect(r.map((x) => x.abcClass)).toEqual(['B', 'A', 'C', 'A', 'C']);
    expect(r[1]).toMatchObject({ share: 70, cumulative: 70, rank: 1 });
    expect(r[3]).toMatchObject({ share: 15, cumulative: 85, rank: 2 });
    expect(r[0]).toMatchObject({ share: 10, cumulative: 95, rank: 3 });
    expect(r[4]).toMatchObject({ share: 5, cumulative: 100, rank: 4 }); // começa em 95 %: C
    expect(r[2]).toMatchObject({ share: 0, abcClass: 'C', rank: 5 });
  });

  it('um item que passa de 80 % sozinho é A', () => {
    expect(abcOf([90, 10]).map((x) => x.abcClass)).toEqual(['A', 'B']);
  });

  it('lista vazia e todos zero', () => {
    expect(abcOf([])).toEqual([]);
    expect(abcOf([0, 0]).every((x) => x.abcClass === 'C')).toBe(true);
  });
});

describe('pedidos da etapa 3', () => {
  const uuid = (n: number) => `0190f2a0-0000-7000-8000-${String(n).padStart(12, '0')}`;

  it('cotação: itens e fornecedores sem repetição', () => {
    const ok = PurchaseQuoteCreateRequestSchema.safeParse({
      unitId: uuid(1),
      items: [{ productId: uuid(2), packs: 3 }],
      supplierIds: [uuid(3), uuid(4)],
    });
    expect(ok.success).toBe(true);
    const dup = PurchaseQuoteCreateRequestSchema.safeParse({
      unitId: uuid(1),
      items: [
        { productId: uuid(2), packs: 3 },
        { productId: uuid(2), packs: 1 },
      ],
      supplierIds: [uuid(3), uuid(3)],
    });
    expect(dup.success).toBe(false);
  });

  it('proposta: quem respondeu tem preço; quem não cotou, não', () => {
    expect(PurchaseQuoteResponseRequestSchema.safeParse({ version: 1, status: 'responded', prices: [] }).success).toBe(
      false,
    );
    expect(PurchaseQuoteResponseRequestSchema.safeParse({ version: 1, status: 'declined' }).success).toBe(true);
    expect(
      PurchaseQuoteResponseRequestSchema.safeParse({
        version: 1,
        status: 'declined',
        prices: [{ itemId: uuid(5), packPrice: '10' }],
      }).success,
    ).toBe(false);
  });

  it('parâmetros de rentabilidade: soma abaixo de 100 % e mínima ≤ meta', () => {
    expect(StockMarginSettingsUpdateRequestSchema.safeParse({ taxPct: '12' }).success).toBe(true);
    expect(StockMarginSettingsUpdateRequestSchema.safeParse({ taxPct: '60', commissionPct: '40' }).success).toBe(false);
    expect(
      StockMarginSettingsUpdateRequestSchema.safeParse({ taxPct: '10', targetMarginPct: '20', minimumMarginPct: '30' })
        .success,
    ).toBe(false);
  });
});
