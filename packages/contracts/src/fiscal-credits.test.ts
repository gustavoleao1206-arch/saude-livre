import { describe, expect, it } from 'vitest';
import {
  type CreditForReversal,
  creditReversalProposal,
  FISCAL_CREDIT_INITIAL_STATUS,
  FISCAL_CREDIT_RULE_INFO,
  FISCAL_CREDIT_RULES,
  FiscalCreditBatchRequestSchema,
  FiscalCreditConfirmRequestSchema,
  type FiscalCreditFacts,
  FiscalCreditListQuerySchema,
  FiscalCreditLossReviewRequestSchema,
  fiscalCreditRule,
} from './index.js';

const ID = '019a3c1e-0000-7000-8000-000000000001';
const fatos = (over: Partial<FiscalCreditFacts> = {}): FiscalCreditFacts => ({
  referenceOn: '2027-01-05',
  cbs: '9.00',
  ibs: '1.00',
  ncm: '90183119',
  serviceCode: null,
  simples: false,
  ...over,
});
const servico = (serviceCode: string, over: Partial<FiscalCreditFacts> = {}) =>
  fiscalCreditRule(fatos({ ncm: null, serviceCode, ...over }));

describe('fiscalCreditRule (ADR-0054 §14)', () => {
  it('2026 é o ano de teste: nada gera crédito, nem com o destaque', () => {
    expect(fiscalCreditRule(fatos({ referenceOn: '2026-12-31' }))).toBe('test_year');
    expect(fiscalCreditRule(fatos({ referenceOn: '2027-01-01' }))).toBe('taxed');
    expect(FISCAL_CREDIT_RULE_INFO.test_year.suggestion).toBe('ineligible');
  });

  it('vacina não tem crédito; cobrada por engano, vai para a conferência', () => {
    const vacina = { ncm: '30024120' };
    expect(fiscalCreditRule(fatos({ ...vacina, cbs: null, ibs: null }))).toBe('vaccine_zero_rate');
    expect(fiscalCreditRule(fatos({ ...vacina, cbs: '0.00', ibs: '0.00' }))).toBe('vaccine_zero_rate');
    expect(fiscalCreditRule(fatos(vacina))).toBe('vaccine_taxed');
    // Outro produto biológico da mesma posição não é vacina para medicina humana.
    expect(fiscalCreditRule(fatos({ ncm: '30021590' }))).toBe('taxed');
  });

  it('sem valor não há crédito: zerado não dá direito, e ausente vai para a conferência', () => {
    expect(fiscalCreditRule(fatos({ cbs: '0.00', ibs: '0.00' }))).toBe('zero_amount');
    expect(fiscalCreditRule(fatos({ cbs: null, ibs: null }))).toBe('amount_missing');
    expect(fiscalCreditRule(fatos({ cbs: null, ibs: '1.00' }))).toBe('taxed');
  });

  it('serviço: hotel e parque não dão crédito; plano de saúde e uso pessoal vão para a conferência', () => {
    expect(servico('090101')).toBe('lodging_leisure');
    expect(servico('120501')).toBe('lodging_leisure');
    expect(servico('042201')).toBe('health_plan');
    expect(servico('060101')).toBe('personal_use');
    expect(servico('071001')).toBe('taxed');
    expect(servico('071001', { simples: true })).toBe('simples_supplier');
  });

  it('mercadoria de uso pessoal e fornecedor do Simples vão para a conferência', () => {
    for (const ncm of ['22030000', '22042100', '22083020', '24022000', '71131900', '93020000', '97012100']) {
      expect(fiscalCreditRule(fatos({ ncm }))).toBe('personal_use');
    }
    // Vinagre, água e álcool de limpeza ficam de fora.
    for (const ncm of ['22090000', '22011000', '22071090']) expect(fiscalCreditRule(fatos({ ncm }))).toBe('taxed');
    expect(fiscalCreditRule(fatos({ simples: true }))).toBe('simples_supplier');
  });

  it('toda regra tem vigência, base legal e uma situação de partida', () => {
    for (const rule of FISCAL_CREDIT_RULES) {
      const info = FISCAL_CREDIT_RULE_INFO[rule];
      expect(info.legalBasis).toMatch(/^LC 214\/2025/);
      expect(info.until === null || info.until >= info.from).toBe(true);
      expect(FISCAL_CREDIT_INITIAL_STATUS[info.suggestion]).toBeDefined();
    }
  });
});

describe('creditReversalProposal', () => {
  const credito = (over: Partial<CreditForReversal> = {}): CreditForReversal => ({
    creditId: ID,
    noteNumber: '801',
    issuerName: 'Fornecedor',
    units: 200,
    confirmed: { cbs: '9.00', ibs: '1.00' },
    balance: { cbs: '9.00', ibs: '1.00' },
    ...over,
  });
  const antiga = credito({ creditId: `${ID.slice(0, -1)}2`, noteNumber: '700' });
  const partes = (quantity: number, ...credits: CreditForReversal[]) =>
    creditReversalProposal(quantity, credits)?.credits.map((c) => [c.noteNumber, c.quantity, c.cbs, c.ibs]) ?? null;

  it('tira da compra mais recente e passa para a anterior quando ela acaba', () => {
    expect(partes(50, credito(), antiga)).toEqual([['801', 50, '2.25', '0.25']]);
    expect(partes(250, credito(), antiga)).toEqual([
      ['801', 200, '9.00', '1.00'],
      ['700', 50, '2.25', '0.25'],
    ]);
    expect(creditReversalProposal(250, [credito(), antiga])).toMatchObject({ cbs: '11.25', ibs: '1.25' });
  });

  it('a segunda perda não conta de novo as unidades já estornadas', () => {
    const usada = credito({ balance: { cbs: '2.25', ibs: '0.25' } });
    expect(partes(100, usada, antiga)).toEqual([
      ['801', 50, '2.25', '0.25'],
      ['700', 50, '2.25', '0.25'],
    ]);
  });

  it('perdido tudo, vai o saldo inteiro, sem sobrar centavo do arredondamento', () => {
    const tres = credito({ units: 3, confirmed: { cbs: '1.00', ibs: '0.00' }, balance: { cbs: '1.00', ibs: '0.00' } });
    expect(partes(1, tres)).toEqual([['801', 1, '0.33', '0.00']]);
    expect(partes(2, { ...tres, balance: { cbs: '0.67', ibs: '0.00' } })).toEqual([['801', 2, '0.67', '0.00']]);
    // A perda maior que as compras estorna só o que existe.
    expect(partes(99, tres)).toEqual([['801', 3, '1.00', '0.00']]);
  });

  it('sem crédito, não há proposta', () => {
    expect(partes(10)).toBeNull();
    expect(partes(10, credito({ balance: { cbs: '0.00', ibs: '0.00' } }))).toBeNull();
    // Centavos de menos por unidade: nada a estornar nesta perda.
    expect(
      partes(1, credito({ confirmed: { cbs: '0.01', ibs: '0.00' }, balance: { cbs: '0.01', ibs: '0.00' } })),
    ).toBeNull();
  });
});

describe('pedidos dos créditos', () => {
  it('confirmar pede algum valor; a lista não repete o crédito', () => {
    const confirmar = { cbs: '0.00', ibs: '0.00', version: 1 };
    expect(FiscalCreditConfirmRequestSchema.safeParse(confirmar).success).toBe(false);
    expect(FiscalCreditConfirmRequestSchema.parse({ ...confirmar, ibs: '0.01' })).toMatchObject({ note: null });
    const credito = { id: ID, version: 1 };
    expect(FiscalCreditBatchRequestSchema.safeParse({ credits: [credito] }).success).toBe(true);
    expect(FiscalCreditBatchRequestSchema.safeParse({ credits: [credito, credito] }).success).toBe(false);
    expect(FiscalCreditBatchRequestSchema.safeParse({ credits: [] }).success).toBe(false);
  });

  it('o crédito da perda só fica com o motivo, e o período tem que estar em ordem', () => {
    expect(FiscalCreditLossReviewRequestSchema.safeParse({ outcome: 'kept' }).success).toBe(false);
    expect(FiscalCreditLossReviewRequestSchema.safeParse({ outcome: 'reversed' }).success).toBe(false);
    expect(FiscalCreditListQuerySchema.safeParse({ from: '2027-02-01', to: '2027-01-01' }).success).toBe(false);
    expect(FiscalCreditListQuerySchema.parse({ status: 'pending' })).toMatchObject({ status: 'pending' });
  });
});
