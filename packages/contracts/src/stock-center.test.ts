import { describe, expect, it } from 'vitest';
import {
  coverageDaysOf,
  expiryBandOf,
  expiryRiskOf,
  splitDoses,
  STOCK_EXPIRY_BANDS,
  StockCenterKpisSchema,
  StockCenterLotsQuerySchema,
  StockCenterQuerySchema,
  stockLevelOf,
  StockMinimumsUpdateRequestSchema,
} from './index.js';

const UNIT = '00000000-0000-4000-8000-000000000001';
const VACCINE = '00000000-0000-4000-8000-000000000002';

describe('ADR-0045: regras da central do estoque', () => {
  it('lucro previsto negativo é resposta válida; os outros valores continuam sem sinal', () => {
    const money = StockCenterKpisSchema.shape.money.unwrap().shape;
    expect(money.grossProfit.safeParse('-40.00').success).toBe(true);
    expect(money.grossProfit.safeParse('300.00').success).toBe(true);
    expect(money.costValue.safeParse('-40.00').success).toBe(false);
  });

  it('cobertura: dias que o disponível dura na saída média; sem saída, sem cobertura', () => {
    expect(coverageDaysOf(18, 6 / 30)).toBe(90);
    expect(coverageDaysOf(10, 3)).toBe(3.3);
    expect(coverageDaysOf(0, 1)).toBe(0);
    expect(coverageDaysOf(50, 0)).toBeNull();
  });

  it('nível: sem estoque, crítico, baixo, saudável e excesso, com e sem mínimo', () => {
    const level = (available: number, minimum: number | null, maximum: number | null, dailyOutflow: number) =>
      stockLevelOf({ available, minimum, maximum, dailyOutflow });
    expect(level(0, 20, null, 1)).toBe('out');
    // Com mínimo: abaixo da metade do mínimo ou cobertura < 7 dias é crítico; abaixo do mínimo é baixo.
    expect(level(9, 20, null, 0)).toBe('critical');
    expect(level(10, 20, null, 0)).toBe('low');
    expect(level(30, 20, null, 5)).toBe('critical');
    expect(level(25, 20, 60, 1)).toBe('healthy');
    expect(level(61, 20, 60, 1)).toBe('excess');
    // Sem mínimo: pela cobertura (7 e 15 dias); sem máximo, excesso acima de 180 dias.
    expect(level(6, null, null, 1)).toBe('critical');
    expect(level(14, null, null, 1)).toBe('low');
    expect(level(100, null, null, 1)).toBe('healthy');
    expect(level(181, null, null, 1)).toBe('excess');
    // Sem saída e sem mínimo não há como dizer que falta.
    expect(level(5, null, null, 0)).toBe('healthy');
    expect(level(5, 0, null, 0)).toBe('healthy');
  });

  it('faixas de validade sem sobreposição: cada dia cai em uma só', () => {
    expect(expiryBandOf(-1)).toBe('expired');
    expect([0, 7, 8, 15, 16, 30, 31, 60, 61, 90, 91, 180, 181].map(expiryBandOf)).toEqual([
      'd0_7',
      'd0_7',
      'd8_15',
      'd8_15',
      'd16_30',
      'd16_30',
      'd31_60',
      'd31_60',
      'd61_90',
      'd61_90',
      'd91_180',
      'd91_180',
      'd181_plus',
    ]);
    const seen = new Set<string>();
    for (let d = -5; d <= 400; d++) seen.add(expiryBandOf(d));
    expect([...seen]).toEqual([...STOCK_EXPIRY_BANDS]);
  });

  it('cada dose física numa só situação; lote vencido conta inteiro como vencido', () => {
    expect(splitDoses({ onHand: 10, reserved: 2, blocked: 3, expired: false, expiredVialDoses: 9 })).toEqual({
      available: 0,
      reserved: 2,
      quarantine: 3,
      expired: 5,
    });
    expect(splitDoses({ onHand: 10, reserved: 2, blocked: 3, expired: false })).toEqual({
      available: 5,
      reserved: 2,
      quarantine: 3,
      expired: 0,
    });
    expect(splitDoses({ onHand: 10, reserved: 2, blocked: 3, expired: true })).toEqual({
      available: 0,
      reserved: 0,
      quarantine: 0,
      expired: 10,
    });
    for (const s of [
      { onHand: 4, reserved: 4, blocked: 0, expired: false },
      { onHand: 4, reserved: 0, blocked: 4, expired: false },
      { onHand: 0, reserved: 0, blocked: 0, expired: false },
    ]) {
      const split = splitDoses(s);
      expect(split.available + split.reserved + split.quarantine + split.expired).toBe(s.onHand);
      expect(split.available).toBeGreaterThanOrEqual(0);
    }
  });

  it('risco de vencer pelo FEFO: o lote que vence antes é usado primeiro; vencido não é risco', () => {
    // 0,2 dose/dia: até o dia 20 saem 4 doses do primeiro lote; o segundo tem tempo de sobra.
    expect(
      expiryRiskOf(
        [
          { doses: 13, daysToExpiry: 20 },
          { doses: 7, daysToExpiry: 200 },
        ],
        0.2,
      ),
    ).toEqual([9, 0]);
    // Sem saída, tudo o que vence fica em risco.
    expect(expiryRiskOf([{ doses: 5, daysToExpiry: 10 }], 0)).toEqual([5]);
    expect(
      expiryRiskOf(
        [
          { doses: 5, daysToExpiry: -1 },
          { doses: 5, daysToExpiry: 4 },
        ],
        1,
      ),
    ).toEqual([0, 0]);
    // 1 dose/dia: até o dia 5 saem 6 doses (dias 0 a 5) do primeiro lote (2 em risco); até o dia 9 saem mais 4 do segundo.
    expect(
      expiryRiskOf(
        [
          { doses: 8, daysToExpiry: 5 },
          { doses: 10, daysToExpiry: 9 },
        ],
        1,
      ),
    ).toEqual([2, 6]);
  });

  it('consultas: período só entre os aceitos; faixa e vacina validadas', () => {
    expect(StockCenterQuerySchema.parse({}).periodDays).toBe('90');
    expect(StockCenterQuerySchema.safeParse({ periodDays: '7' }).success).toBe(false);
    expect(StockCenterQuerySchema.safeParse({ unitId: 'x' }).success).toBe(false);
    expect(StockCenterLotsQuerySchema.parse({ unitId: UNIT, band: 'd16_30', vaccineId: VACCINE })).toMatchObject({
      band: 'd16_30',
    });
    expect(StockCenterLotsQuerySchema.safeParse({ band: 'd999' }).success).toBe(false);
  });

  it('mínimo ≤ ideal ≤ máximo, com ideal e máximo opcionais', () => {
    const parse = (item: Record<string, unknown>) =>
      StockMinimumsUpdateRequestSchema.safeParse({ unitId: UNIT, minimums: [{ vaccineId: VACCINE, ...item }] });
    expect(parse({ minDoses: 20 }).success).toBe(true);
    expect(parse({ minDoses: 20, idealDoses: 30, maxDoses: 60 }).success).toBe(true);
    expect(parse({ minDoses: 20, maxDoses: 20 }).success).toBe(true);
    const lowIdeal = parse({ minDoses: 20, idealDoses: 10 });
    expect(lowIdeal.success).toBe(false);
    expect(lowIdeal.error?.issues[0]?.path).toEqual(['minimums', 0, 'idealDoses']);
    const lowMax = parse({ minDoses: 20, idealDoses: 30, maxDoses: 25 });
    expect(lowMax.error?.issues[0]?.path).toEqual(['minimums', 0, 'maxDoses']);
    expect(parse({ minDoses: 20, maxDoses: 10 }).success).toBe(false);
  });
});
