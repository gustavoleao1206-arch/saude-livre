import { describe, expect, it } from 'vitest';
import {
  AssessmentAdjustmentCreateRequestSchema,
  assessmentBalance,
  AssessmentCloseRequestSchema,
  assessmentDueRule,
  assessTax,
  FiscalAssessmentQuerySchema,
} from './index.js';

describe('apuração de CBS e IBS (ADR-0057)', () => {
  it('o que sobra de crédito passa para o mês seguinte, e o saldo positivo é a pagar', () => {
    expect(assessTax({ carriedIn: 0n, debits: 10_000n, credits: 2_500n, adjustments: 0n })).toEqual({
      payable: 7_500n,
      carriedOut: 0n,
    });
    expect(assessTax({ carriedIn: 1_000n, debits: 2_000n, credits: 4_000n, adjustments: 500n })).toEqual({
      payable: 0n,
      carriedOut: 2_500n,
    });
    expect(assessTax({ carriedIn: 500n, debits: 500n, credits: 0n, adjustments: 0n })).toEqual({
      payable: 0n,
      carriedOut: 0n,
    });
    // Mês só com devoluções: o débito fica negativo e vira saldo a recuperar.
    expect(assessTax({ carriedIn: 0n, debits: -300n, credits: 0n, adjustments: 0n })).toEqual({
      payable: 0n,
      carriedOut: 300n,
    });
  });

  it('os vencimentos de 2027 seguem o Ato Conjunto 15, e de novembro em diante, o Decreto', () => {
    const last = (monthsAfter: number, estimate: boolean) => ({ monthsAfter, day: 'last', estimate });
    expect(assessmentDueRule('cbs', '2027-01')).toEqual(last(2, true));
    expect(assessmentDueRule('cbs', '2027-05')).toEqual(last(2, true));
    // IBS de janeiro a março: todos no último dia útil de abril, sem estimativa.
    expect(['2027-01', '2027-02', '2027-03'].map((m) => assessmentDueRule('ibs', m))).toEqual([
      last(3, false),
      last(2, false),
      last(1, false),
    ]);
    expect(assessmentDueRule('ibs', '2027-04')).toEqual(last(2, true));
    for (const tax of ['cbs', 'ibs'] as const) {
      expect(assessmentDueRule(tax, '2027-06')).toEqual({ monthsAfter: 2, day: 15, estimate: true });
      expect(assessmentDueRule(tax, '2027-10')).toEqual({ monthsAfter: 2, day: 15, estimate: true });
      expect(assessmentDueRule(tax, '2027-11')).toEqual(last(1, false));
      expect(assessmentDueRule(tax, '2028-06')).toEqual(last(1, false));
    }
  });

  it('o fechamento confere o saldo com sinal', () => {
    expect(assessmentBalance({ payable: '12.50', carriedOut: '0.00' })).toBe('12.50');
    expect(assessmentBalance({ payable: '0.00', carriedOut: '3.20' })).toBe('-3.20');
    const body = { company: '11222333', month: '2027-01', expected: { cbs: '12.50', ibs: '-3.20' } };
    expect(AssessmentCloseRequestSchema.parse(body)).toEqual({ ...body, acknowledged: [], note: null });
    expect(AssessmentCloseRequestSchema.safeParse({ ...body, company: '1122233' }).success).toBe(false);
  });

  it('o ajuste tem sinal, não é zero e pede o motivo', () => {
    const body = { company: '11222333', month: '2027-02', tax: 'cbs', amount: '-10.5', reason: 'Acréscimo do estorno' };
    expect(AssessmentAdjustmentCreateRequestSchema.safeParse(body).success).toBe(true);
    expect(AssessmentAdjustmentCreateRequestSchema.safeParse({ ...body, amount: '0.00' }).success).toBe(false);
    expect(AssessmentAdjustmentCreateRequestSchema.safeParse({ ...body, reason: '' }).success).toBe(false);
  });

  it('a consulta aceita a empresa e o mês opcionais, e não volta antes de 2026', () => {
    expect(FiscalAssessmentQuerySchema.safeParse({}).success).toBe(true);
    expect(FiscalAssessmentQuerySchema.safeParse({ month: '2025-12' }).success).toBe(false);
  });
});
