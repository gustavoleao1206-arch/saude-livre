import { describe, expect, it } from 'vitest';
import {
  FinanceDepositConfirmRequestSchema,
  FinanceTransferCreateRequestSchema,
  SettlementBatchCreateRequestSchema,
  settlementLineCents,
  FinanceTitleCreateRequestSchema,
  FinanceTitleListQuerySchema,
  FinanceTitleUpdateRequestSchema,
  ClientCompanyCreateRequestSchema,
  SaleCreateRequestSchema,
  SaleExchangeRequestSchema,
  SaleUpdateRequestSchema,
  ClientCompanyUpdateRequestSchema,
  CompanyContractCreateRequestSchema,
  CompanyContractReasonRequestSchema,
  CompanyContractUpdateRequestSchema,
  isContractInForce,
  problemCodeInfo,
  suggestLateCharges,
  settlementLineChargesCents,
  settlementTitleChargesCents,
  ClientCompanySearchRequestSchema,
  ClientCompanyListQuerySchema,
  FinanceTitleSchema,
  FinanceTitleListItemSchema,
} from './index.js';

const VACINA = '01900000-0000-7000-8000-000000000001';
const SERVICO = '01900000-0000-7000-8000-000000000002';
const EMPRESA = '01900000-0000-7000-8000-000000000003';
const UNIDADE = '01900000-0000-7000-8000-000000000004';

describe('Etapa 4b (0.6.0): empresas clientes', () => {
  it('cadastro: CNPJ com máscara normalizado; opcionais nulos; endereço opcional', () => {
    const r = ClientCompanyCreateRequestSchema.parse({ cnpj: '11.222.333/0001-81', corporateName: '  Empresa Ltda ' });
    expect(r).toMatchObject({
      cnpj: '11222333000181',
      corporateName: 'Empresa Ltda',
      tradeName: null,
      billingEmail: null,
      address: null,
      contactName: null,
      contactEmail: null,
      contactPhone: null,
    });
  });

  it('cadastro: CNPJ inválido e e-mail de cobrança inválido são recusados', () => {
    expect(
      ClientCompanyCreateRequestSchema.safeParse({ cnpj: '11222333000182', corporateName: 'X Ltda' }).success,
    ).toBe(false);
    const r = ClientCompanyCreateRequestSchema.safeParse({
      cnpj: '11222333000181',
      corporateName: 'X Ltda',
      billingEmail: 'nao-e-email',
    });
    expect(r.error?.issues.map((i) => i.path.join('.'))).toEqual(['billingEmail']);
  });

  it('edição: exige ao menos um campo além da versão; o CNPJ não entra', () => {
    expect(ClientCompanyUpdateRequestSchema.safeParse({ version: 1 }).success).toBe(false);
    const r = ClientCompanyUpdateRequestSchema.parse({ version: 1, cnpj: '11222333000181', tradeName: 'Nova' });
    expect(r).toEqual({ version: 1, tradeName: 'Nova' });
  });
});

describe('Etapa 4b (0.6.0): contratos de empresa', () => {
  const base = { companyId: EMPRESA, unitId: UNIDADE, startsOn: '2026-01-01', paymentTermDays: 30 };

  it('criação: padrões (1 parcela, sem multa e juros, pré-pago, sem preços)', () => {
    expect(CompanyContractCreateRequestSchema.parse(base)).toMatchObject({
      endsOn: null,
      installments: 1,
      lateFinePercent: '0',
      lateInterestPercent: '0',
      modality: 'prepaid',
      notes: null,
      prices: [],
    });
  });

  it('criação: fim antes do início, prazo e parcelas fora da faixa, multa e juros acima do teto', () => {
    const paths = (body: object) =>
      CompanyContractCreateRequestSchema.safeParse({ ...base, ...body }).error?.issues.map((i) => i.path.join('.'));
    expect(paths({ endsOn: '2025-12-31' })).toEqual(['endsOn']);
    expect(paths({ paymentTermDays: 181 })).toEqual(['paymentTermDays']);
    expect(paths({ installments: 13 })).toEqual(['installments']);
    expect(paths({ lateFinePercent: '20.01' })).toEqual(['lateFinePercent']);
    expect(paths({ lateInterestPercent: '10.5' })).toEqual(['lateInterestPercent']);
    expect(paths({ endsOn: '2026-01-01', installments: 12, lateFinePercent: '2', lateInterestPercent: '1' })).toBe(
      undefined,
    );
  });

  it('preços: cada item uma vez; preço maior que zero', () => {
    const preco = (itemKind: string, itemId: string, price: string) => ({ itemKind, itemId, price });
    expect(
      CompanyContractCreateRequestSchema.safeParse({
        ...base,
        prices: [preco('vaccine', VACINA, '100'), preco('service', SERVICO, '30.50')],
      }).success,
    ).toBe(true);
    expect(
      CompanyContractCreateRequestSchema.safeParse({
        ...base,
        prices: [preco('vaccine', VACINA, '100'), preco('vaccine', VACINA, '90')],
      }).success,
    ).toBe(false);
    expect(
      CompanyContractCreateRequestSchema.safeParse({ ...base, prices: [preco('vaccine', VACINA, '0')] }).success,
    ).toBe(false);
  });

  it('edição do rascunho: ao menos um campo; a empresa não muda; fim antes do início', () => {
    expect(CompanyContractUpdateRequestSchema.safeParse({ version: 1 }).success).toBe(false);
    expect(CompanyContractUpdateRequestSchema.parse({ version: 2, companyId: EMPRESA, installments: 3 })).toEqual({
      version: 2,
      installments: 3,
    });
    expect(
      CompanyContractUpdateRequestSchema.safeParse({ version: 1, startsOn: '2026-02-01', endsOn: '2026-01-01' })
        .success,
    ).toBe(false);
  });

  it('encerrar e cancelar exigem o motivo', () => {
    expect(CompanyContractReasonRequestSchema.safeParse({ version: 1 }).success).toBe(false);
    expect(CompanyContractReasonRequestSchema.safeParse({ version: 1, reason: 'Fim da parceria' }).success).toBe(true);
  });

  it('vigência: ativo e com hoje entre o início e o fim (inclusive)', () => {
    const c = { status: 'active' as const, startsOn: '2026-01-01', endsOn: '2026-12-31' };
    expect(isContractInForce(c, '2026-01-01')).toBe(true);
    expect(isContractInForce(c, '2026-12-31')).toBe(true);
    expect(isContractInForce(c, '2027-01-01')).toBe(false);
    expect(isContractInForce(c, '2025-12-31')).toBe(false);
    expect(isContractInForce({ ...c, endsOn: null }, '2030-06-01')).toBe(true);
    expect(isContractInForce({ ...c, status: 'draft' }, '2026-06-01')).toBe(false);
    expect(isContractInForce({ ...c, status: 'ended' }, '2026-06-01')).toBe(false);
  });

  it('erros novos com o status da proposta (4.5)', () => {
    expect(problemCodeInfo('company.cnpj_duplicate').status).toBe(409);
    expect(problemCodeInfo('contract.has_sales').status).toBe(409);
    expect(problemCodeInfo('contract.item_not_covered').status).toBe(422);
    expect(problemCodeInfo('contract.prices_required').status).toBe(422);
  });
});

describe('Etapa 4b (0.6.0): venda à empresa', () => {
  const vacina = (beneficiaryPersonId: string | null = null) => ({
    itemKind: 'vaccine',
    itemId: VACINA,
    beneficiaryPersonId,
    quantity: 10,
    intent: 'scheduled',
  });
  const paths = (r: { error?: { issues: { path: PropertyKey[] }[] } }) => r.error?.issues.map((i) => i.path.join('.'));

  it('pela empresa: contrato obrigatório, sem pagador, beneficiário opcional (decisão 9)', () => {
    const ok = SaleCreateRequestSchema.parse({
      unitId: UNIDADE,
      customerKind: 'company',
      contractId: EMPRESA,
      items: [vacina()],
    });
    expect(ok).toMatchObject({ customerKind: 'company', contractId: EMPRESA, payerPersonId: null });
    expect(
      paths(SaleCreateRequestSchema.safeParse({ unitId: UNIDADE, customerKind: 'company', items: [vacina()] })),
    ).toEqual(['contractId']);
    expect(
      paths(
        SaleCreateRequestSchema.safeParse({
          unitId: UNIDADE,
          customerKind: 'company',
          contractId: EMPRESA,
          payerPersonId: SERVICO,
          items: [vacina()],
        }),
      ),
    ).toEqual(['payerPersonId']);
  });

  it('pela pessoa (o padrão): pagador e beneficiário de cada vacina; sem contrato', () => {
    expect(paths(SaleCreateRequestSchema.safeParse({ unitId: UNIDADE, items: [vacina()] }))).toEqual([
      'payerPersonId',
      'items.0.beneficiaryPersonId',
    ]);
    expect(
      paths(
        SaleCreateRequestSchema.safeParse({
          unitId: UNIDADE,
          payerPersonId: SERVICO,
          contractId: EMPRESA,
          items: [vacina(SERVICO)],
        }),
      ),
    ).toEqual(['contractId']);
  });

  it('a edição não muda o tipo nem o contrato; a troca exige o beneficiário da vacina nova', () => {
    const edit = SaleUpdateRequestSchema.parse({
      version: 1,
      customerKind: 'person',
      contractId: EMPRESA,
      items: [vacina()],
    });
    expect(edit).not.toHaveProperty('customerKind');
    expect(edit).not.toHaveProperty('contractId');
    expect(
      paths(
        SaleExchangeRequestSchema.safeParse({
          version: 1,
          cancel: [{ itemId: VACINA, quantity: 1 }],
          add: [vacina()],
          reason: 'Troca',
        }),
      ),
    ).toEqual(['add.0.beneficiaryPersonId']);
  });
});

describe('Etapa 4b (0.6.0): títulos', () => {
  const base = {
    direction: 'payable',
    unitId: UNIDADE,
    counterparty: { kind: 'other', name: 'Concessionária de energia' },
    categoryId: SERVICO,
    description: 'Conta de energia',
    dueOn: '2026-12-10',
    amount: '100',
  };

  it('lançamento manual: padrões, contraparte por tipo, parcelas de 1 a 60, valor maior que zero', () => {
    expect(FinanceTitleCreateRequestSchema.parse(base)).toMatchObject({
      installments: 1,
      documentNumber: null,
      expectedAccountId: null,
    });
    const paths = (patch: object) =>
      FinanceTitleCreateRequestSchema.safeParse({ ...base, ...patch }).error?.issues.map((i) => i.path.join('.'));
    expect(paths({ counterparty: { kind: 'supplier' } })).toEqual(['counterparty.supplierId']);
    expect(paths({ counterparty: { kind: 'person', personId: EMPRESA } })).toEqual(['counterparty.kind']);
    expect(paths({ installments: 61 })).toEqual(['installments']);
    expect(paths({ amount: '0' })).toEqual(['amount']);
  });

  it('edição exige um campo; filtros recusam o fim antes do início', () => {
    expect(FinanceTitleUpdateRequestSchema.safeParse({ version: 1 }).success).toBe(false);
    expect(FinanceTitleUpdateRequestSchema.safeParse({ version: 1, dueOn: '2027-01-01' }).success).toBe(true);
    expect(
      FinanceTitleListQuerySchema.safeParse({ dueFrom: '2026-12-10', dueTo: '2026-12-01' }).error?.issues[0]?.path,
    ).toEqual(['dueTo']);
  });
});

describe('Etapa 4b (0.6.0): baixas e transferências', () => {
  it('valor da linha: principal + juros + multa − desconto − retenções; o débito do adquirente, negativo', () => {
    const line = { principal: '100', interest: '2', fine: '1', discount: '0.50', withheld: '4.65' };
    expect(settlementLineCents(line)).toBe(9785n);
    expect(settlementLineCents({ ...line, interest: '0', fine: '0', discount: '0', withheld: '0' }, true)).toBe(
      -10000n,
    );
  });

  it('lote: ao menos uma linha, sem título repetido; ajuste diferente de zero; padrões zerados', () => {
    const base = { accountId: VACINA, settledOn: '2026-01-05', lines: [{ titleId: SERVICO, principal: '10' }] };
    expect(SettlementBatchCreateRequestSchema.parse(base).lines[0]).toMatchObject({
      interest: '0',
      fine: '0',
      discount: '0',
      withheld: '0',
    });
    const paths = (patch: object) =>
      SettlementBatchCreateRequestSchema.safeParse({ ...base, ...patch }).error?.issues.map((i) => i.path.join('.'));
    expect(paths({ lines: [] })).toEqual(['lines']);
    expect(paths({ lines: [base.lines[0], base.lines[0]] })).toEqual(['lines']);
    expect(paths({ adjustment: { amount: '0', categoryId: EMPRESA } })).toEqual(['adjustment.amount']);
    expect(paths({ adjustment: { amount: '-1.50', categoryId: EMPRESA } })).toBeUndefined();
  });

  it('transferência entre contas diferentes; depósito confirmado com o valor que chegou', () => {
    expect(
      FinanceTransferCreateRequestSchema.safeParse({
        kind: 'transfer',
        fromAccountId: VACINA,
        toAccountId: VACINA,
        amount: '1',
      }).error?.issues[0]?.path,
    ).toEqual(['toAccountId']);
    expect(FinanceDepositConfirmRequestSchema.parse({ receivedAmount: '30' })).toEqual({
      receivedAmount: '30',
      note: null,
      receivedOn: null,
    });
  });
});

describe('Etapa 4b (0.6.1): encargos de atraso sugeridos na baixa (N24)', () => {
  const charges = { finePercent: '2.00', interestPercentPerMonth: '1.00' };

  it('multa uma vez e juros por dia de atraso (mês de 30 dias)', () => {
    expect(
      suggestLateCharges({ openAmount: '1000.00', dueOn: '2026-11-01', settledOn: '2026-11-16', charges }),
    ).toEqual({ fine: '20.00', interest: '5.00' });
  });

  it('arredonda uma vez, meio para cima', () => {
    expect(suggestLateCharges({ openAmount: '333.33', dueOn: '2026-11-01', settledOn: '2026-11-08', charges })).toEqual(
      { fine: '6.67', interest: '0.78' },
    );
  });

  it('em dia, sem vencimento ou sem saldo: nada a sugerir', () => {
    const zero = { fine: '0.00', interest: '0.00' };
    expect(suggestLateCharges({ openAmount: '100.00', dueOn: '2026-11-10', settledOn: '2026-11-10', charges })).toEqual(
      zero,
    );
    expect(suggestLateCharges({ openAmount: '100.00', dueOn: null, settledOn: '2026-11-10', charges })).toEqual(zero);
    expect(suggestLateCharges({ openAmount: '0.00', dueOn: '2026-11-01', settledOn: '2026-11-10', charges })).toEqual(
      zero,
    );
  });

  it('o detalhe do título traz as baixas e os encargos; a lista não', () => {
    expect(Object.keys(FinanceTitleSchema.shape)).toEqual(expect.arrayContaining(['settlements', 'lateCharges']));
    expect(Object.keys(FinanceTitleListItemSchema.shape)).not.toContain('settlements');
  });
});

describe('Etapa 4b (0.6.2): decisões 29 e 32', () => {
  const line = (extra: object) => ({
    principal: '100.00',
    interest: '0',
    fine: '0',
    discount: '0',
    withheld: '0',
    ...extra,
  });

  it('decisão 29: a pagar, todo juro ou multa conta; a receber, desconto + retenções acima de 5 %', () => {
    expect(settlementLineChargesCents('payable', line({ interest: '1.00', fine: '0.50' }))).toEqual({
      used: 150n,
      free: 0n,
    });
    expect(settlementLineChargesCents('receivable', line({ discount: '3.00', withheld: '2.00' }))).toEqual({
      used: 500n,
      free: 500n,
    });
  });

  it('F7 (0.6.5): a pagar, o desconto até 5 % é livre; acima, entra inteiro com os juros; o título soma as linhas', () => {
    expect(settlementLineChargesCents('payable', line({ discount: '5.00' }))).toEqual({ used: 0n, free: 0n });
    expect(settlementLineChargesCents('payable', line({ discount: '5.01', interest: '1.00' }))).toEqual({
      used: 601n,
      free: 0n,
    });
    expect(settlementLineChargesCents('payable', line({ discount: '99.99' }))).toEqual({ used: 9999n, free: 0n });
    // O livre soma o principal das linhas: 5,00 + 2,50; o desconto 7,51 passa.
    const title = [line({ discount: '5.00' }), line({ principal: '50.00', discount: '2.51' })];
    expect(settlementTitleChargesCents('payable', title)).toEqual({ used: 751n, free: 0n });
    expect(settlementTitleChargesCents('receivable', title)).toEqual({ used: 751n, free: 750n });
    expect(settlementTitleChargesCents('payable', [line({ discount: '5.00' }), line({ principal: '50.00' })])).toEqual({
      used: 0n,
      free: 0n,
    });
  });

  it('decisão 32: o texto da busca vai no corpo; a lista não aceita mais o `q`', () => {
    expect(ClientCompanySearchRequestSchema.parse({ q: 'Indústria' })).toMatchObject({ q: 'Indústria' });
    expect(ClientCompanyListQuerySchema.parse({ q: 'Indústria' })).not.toHaveProperty('q');
  });
});
