import { describe, expect, it } from 'vitest';
import {
  contractWithholdingNotices,
  ContractWithholdingUpdateRequestSchema,
  FinanceTitleCreateRequestSchema,
  NO_WITHHOLDING_RATES,
  settlementTitleChargesCents,
  SettlementLineInputSchema,
  suggestWithholdings,
} from './index.js';

const UUID = '0198c0de-0000-7000-8000-000000000001';

describe('retenções na fonte (ADR-0057)', () => {
  it('a retenção da baixa vem separada por tributo e soma o total', () => {
    const line = { titleId: UUID, principal: '1000.00', withheld: '58.50' };
    const items = [
      { tax: 'irrf', amount: '48.50' },
      { tax: 'csll', amount: '10.00' },
    ];
    expect(SettlementLineInputSchema.safeParse({ ...line, withholdings: items }).success).toBe(true);
    const missing = SettlementLineInputSchema.safeParse(line);
    expect(missing.error?.issues[0]).toMatchObject({ path: ['withheld'], message: 'Separe a retenção por tributo' });
    expect(
      SettlementLineInputSchema.safeParse({ ...line, withholdings: [items[0], { tax: 'irrf', amount: '10.00' }] })
        .success,
    ).toBe(false);
    // Sem retenção, nada muda para quem já chamava.
    expect(SettlementLineInputSchema.safeParse({ titleId: UUID, principal: '10.00' }).success).toBe(true);
  });

  it('na conta a pagar, a retenção aprovada não conta no teto; a receber, continua contando', () => {
    const line = { principal: '1000.00', interest: '0', fine: '0', discount: '0', withheld: '150.00' };
    expect(settlementTitleChargesCents('payable', [line])).toEqual({ used: 0n, free: 0n });
    expect(settlementTitleChargesCents('receivable', [line])).toEqual({ used: 15_000n, free: 5_000n });
  });

  it('a retenção prevista é só da conta a pagar, sem parcelas e menor que o valor', () => {
    const body = {
      direction: 'payable',
      unitId: UUID,
      counterparty: { kind: 'supplier', supplierId: UUID },
      categoryId: UUID,
      description: 'Contabilidade de janeiro',
      dueOn: '2027-02-10',
      amount: '1000.00',
      withholdings: [{ tax: 'irrf', amount: '15.00' }],
    };
    const messageOf = (change: object) =>
      FinanceTitleCreateRequestSchema.safeParse({ ...body, ...change }).error?.issues[0]?.message;
    expect(messageOf({})).toBeUndefined();
    expect(messageOf({ direction: 'receivable' })).toBe('A retenção prevista é só da conta a pagar');
    expect(messageOf({ installments: 2 })).toBe('Com parcelas, informe a retenção em cada conta');
    expect(messageOf({ amount: '15.00' })).toBe('As retenções precisam ser menores que o valor da conta');
  });

  it('a sugestão segue o contrato, e o PIS e a Cofins saem em 2027', () => {
    const rates = { ...NO_WITHHOLDING_RATES, irrf: '4.80', csll: '1.00', pis: '0.65', cofins: '3.00' };
    expect(suggestWithholdings('1000.00', rates, '2026-12-31')).toEqual([
      { tax: 'irrf', amount: '48.00' },
      { tax: 'csll', amount: '10.00' },
      { tax: 'pis', amount: '6.50' },
      { tax: 'cofins', amount: '30.00' },
    ]);
    expect(suggestWithholdings('1000.00', rates, '2027-01-01').map((w) => w.tax)).toEqual(['irrf', 'csll']);
    expect(suggestWithholdings('1000.00', NO_WITHHOLDING_RATES, '2027-01-01')).toEqual([]);
  });

  it('ligar a retenção no contrato pede o motivo', () => {
    const body = { sphere: 'private', onSite: false, rates: NO_WITHHOLDING_RATES };
    expect(ContractWithholdingUpdateRequestSchema.safeParse(body).success).toBe(true);
    const on = { ...body, rates: { ...NO_WITHHOLDING_RATES, csll: '1.00' } };
    expect(ContractWithholdingUpdateRequestSchema.safeParse(on).error?.issues[0]?.path).toEqual(['reason']);
    expect(ContractWithholdingUpdateRequestSchema.safeParse({ ...on, reason: 'Cliente exige' }).success).toBe(true);
  });

  it('os avisos cobrem órgão federal, sede do cliente e PIS e Cofins em 2027', () => {
    const none = { sphere: 'private' as const, onSite: false, rates: NO_WITHHOLDING_RATES };
    expect(contractWithholdingNotices(none, '2027-01-10')).toEqual([]);
    expect(contractWithholdingNotices({ ...none, onSite: true }, '2027-01-10')[0]).toContain('SC Cosit 224/2026');
    expect(contractWithholdingNotices({ ...none, sphere: 'federal' }, '2027-01-10')[0]).toContain('art. 64');
    expect(contractWithholdingNotices({ ...none, sphere: 'municipal' }, '2027-01-10')).toHaveLength(1);
    const old = { ...none, rates: { ...NO_WITHHOLDING_RATES, pis: '0.65' } };
    expect(contractWithholdingNotices(old, '2026-12-31')).toEqual([]);
    expect(contractWithholdingNotices(old, '2027-01-01')).toHaveLength(1);
  });
});
