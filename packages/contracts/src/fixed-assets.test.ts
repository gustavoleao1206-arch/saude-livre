import { describe, expect, it } from 'vitest';
import {
  accumulatedDepreciation,
  depreciatedMonths,
  depreciationOf,
  depreciationYears,
  FixedAssetCreateRequestSchema,
  fixedAssetNotices,
  lifeLabel,
  suggestedLifeMonths,
} from './fixed-assets.js';
import { moneyToCents } from './money.js';

const bem = (over: Partial<Parameters<typeof depreciationOf>[0]> = {}) => ({
  cost: '18000.00',
  lifeMonths: 120,
  inServiceOn: '2026-03-25',
  disposedOn: null,
  ...over,
});

describe('depreciação (ADR-0058 §4)', () => {
  it('começa no mês em que o bem entrou em uso, com a quota inteira', () => {
    expect(depreciationOf(bem(), '2026-02')).toEqual({ before: 0n, quota: 0n, accumulated: 0n });
    expect(depreciationOf(bem(), '2026-03')).toEqual({ before: 0n, quota: 15000n, accumulated: 15000n });
    expect(depreciationOf(bem(), '2026-04')).toEqual({ before: 15000n, quota: 15000n, accumulated: 30000n });
  });

  it('sem data de uso não deprecia', () => {
    expect(depreciationOf(bem({ inServiceOn: null }), '2030-01').accumulated).toBe(0n);
    expect(depreciationYears(bem({ inServiceOn: null }))).toEqual([]);
  });

  it('para no fim da vida, e a soma das quotas é o custo ao centavo', () => {
    const a = bem({ cost: '1000.00', lifeMonths: 7, inServiceOn: '2026-10-01' });
    const months = ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05'];
    const quotas = months.map((m) => depreciationOf(a, m).quota);
    expect(quotas).toEqual([14286n, 14285n, 14286n, 14286n, 14286n, 14285n, 14286n, 0n]);
    expect(quotas.reduce((s, q) => s + q, 0n)).toBe(moneyToCents('1000.00'));
  });

  it('a baixa leva a quota do mês dela e para ali', () => {
    const a = bem({ disposedOn: '2026-05-02' });
    expect(depreciatedMonths(a, '2026-05')).toBe(3);
    expect(depreciationOf(a, '2026-05').quota).toBe(15000n);
    expect(depreciationOf(a, '2026-06')).toEqual({ before: 45000n, quota: 0n, accumulated: 45000n });
  });

  it('entrou em uso e saiu no mesmo mês: uma quota', () => {
    expect(depreciationOf(bem({ disposedOn: '2026-03-30' }), '2026-03').accumulated).toBe(15000n);
  });

  it('o acumulado arredonda meio para cima', () => {
    expect(accumulatedDepreciation(1n, 2, 1)).toBe(1n);
    expect(accumulatedDepreciation(100n, 3, 1)).toBe(33n);
    expect(accumulatedDepreciation(100n, 3, 2)).toBe(67n);
  });

  it('ano a ano: o primeiro e o último são parciais, e o último fecha em zero', () => {
    const years = depreciationYears(bem({ lifeMonths: 24 }));
    expect(years).toEqual([
      { year: 2026, quota: '7500.00', accumulated: '7500.00', bookValue: '10500.00' },
      { year: 2027, quota: '9000.00', accumulated: '16500.00', bookValue: '1500.00' },
      { year: 2028, quota: '1500.00', accumulated: '18000.00', bookValue: '0.00' },
    ]);
    expect(depreciationYears(bem({ disposedOn: '2027-01-10' })).map((y) => y.year)).toEqual([2026, 2027]);
  });
});

describe('vida útil', () => {
  it('a do bem usado é o maior entre a metade da vida e o que resta dela', () => {
    expect(suggestedLifeMonths('cold_chain')).toBe(120);
    expect(suggestedLifeMonths('cold_chain', { firstUsedOn: '2024-12-01', acquiredOn: '2026-12-10' })).toBe(96);
    expect(suggestedLifeMonths('cold_chain', { firstUsedOn: '2018-01-01', acquiredOn: '2026-12-10' })).toBe(60);
    expect(suggestedLifeMonths('other')).toBeNull();
  });

  it('avisa a vida mais curta que a da Receita e o bem de pequeno valor', () => {
    const a = {
      kind: 'computer',
      cost: '4500.00',
      lifeMonths: 60,
      acquiredOn: '2026-12-01',
      firstUsedOn: null,
    } as const;
    expect(fixedAssetNotices(a)).toEqual([]);
    expect(fixedAssetNotices({ ...a, lifeMonths: 36 })).toEqual([expect.stringContaining('(5 anos)')]);
    expect(fixedAssetNotices({ ...a, cost: '1200.00' })).toEqual([expect.stringContaining('direto para despesa')]);
    expect(fixedAssetNotices({ ...a, kind: 'other', lifeMonths: 6 })).toEqual([]);
    // O bem sem conta a pagar, com data de quando o Contábil já valia.
    const month = a.acquiredOn.slice(0, 7);
    expect(fixedAssetNotices({ ...a, priorTo: month })).toEqual([expect.stringContaining('lance a conta a pagar')]);
    expect(fixedAssetNotices({ ...a, priorTo: '2999-01' })).toEqual([]);
  });

  it('escreve anos e meses', () => {
    expect([1, 12, 13, 66, 120].map(lifeLabel)).toEqual([
      '1 mês',
      '1 ano',
      '1 ano e 1 mês',
      '5 anos e 6 meses',
      '10 anos',
    ]);
  });
});

describe('cadastro', () => {
  const base = {
    source: 'prior',
    unitId: '01a28e5c-d556-7ddc-b680-0ec6af285d40',
    name: 'Câmara fria',
    kind: 'cold_chain',
    use: 'service',
    cost: '18000.00',
    acquiredOn: '2026-03-20',
    inServiceOn: '2026-03-25',
    lifeMonths: 120,
  };
  const erros = (over: object) =>
    FixedAssetCreateRequestSchema.safeParse({ ...base, ...over }).error?.issues.map((i) => i.path.join('.')) ?? [];

  it('a compra pede a conta; o bem que já era da empresa não tem', () => {
    expect(erros({})).toEqual([]);
    expect(erros({ source: 'purchase' })).toEqual(['titleId']);
    expect(erros({ titleId: base.unitId })).toEqual(['titleId']);
    expect(erros({ source: 'purchase', titleId: base.unitId })).toEqual([]);
  });

  it('confere as datas, o custo e a vida', () => {
    expect(erros({ inServiceOn: '2026-03-19' })).toEqual(['inServiceOn']);
    expect(erros({ firstUsedOn: '2026-03-21' })).toEqual(['firstUsedOn']);
    expect(erros({ inServiceOn: null })).toEqual([]);
    expect(erros({ cost: '0.00' })).toEqual(['cost']);
    expect(erros({ lifeMonths: 0 })).toEqual(['lifeMonths']);
    expect(erros({ lifeMonths: 601 })).toEqual(['lifeMonths']);
  });
});
