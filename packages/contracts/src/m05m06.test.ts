import { describe, expect, it } from 'vitest';
import {
  allocateLargestRemainder,
  APPROVAL_PERMISSION_CODES,
  AUDIT_ACTION_LABELS,
  AUDIT_ACTIONS,
  cancelledDosesValue,
  CardFeeRuleCreateRequestSchema,
  CashExpenseCreateRequestSchema,
  effectiveDiscountPercent,
  FINANCE_MOVEMENT_KINDS,
  FINANCE_MOVEMENT_SIGNS,
  FINANCE_SYSTEM_CATEGORIES,
  FinanceAccountCreateRequestSchema,
  isApprovalPermission,
  PERMISSION_CATALOG,
  percentOfCents,
  PROBLEM_CODES,
  refundDueCents,
  SaleCreateRequestSchema,
  SaleItemRequestSchema,
  SalePaymentCreateRequestSchema,
  SalePriceCreateRequestSchema,
  SaleRefundRerouteRequestSchema,
  SaleRequestCreateRequestSchema,
  splitInstallments,
} from './index.js';
import * as C from './index.js';

const UUID = '0190a000-0000-7000-8000-000000000001';
const UUID2 = '0190a000-0000-7000-8000-000000000002';
const E2E = 'E1234567820261114123456789012345';

const entry = (code: string) => PERMISSION_CATALOG.find((p) => p.code === code);

describe('permissões da Etapa 4a', () => {
  it('códigos novos com módulo, MFA e escopo da proposta (2.3)', () => {
    expect(entry('sales.write')).toMatchObject({ module: 'sales', sensitive: false, networkOnly: false });
    expect(entry('sales.cash.operate')).toMatchObject({ module: 'sales', sensitive: false, networkOnly: false });
    expect(entry('sales.approve')).toMatchObject({ module: 'sales', sensitive: true, networkOnly: false });
    expect(entry('sales.prices.manage')).toMatchObject({ module: 'sales', sensitive: true, networkOnly: true });
    expect(entry('finance.write')).toMatchObject({ module: 'finance', sensitive: true, networkOnly: false });
    expect(entry('finance.approve')).toMatchObject({ module: 'finance', sensitive: true, networkOnly: true });
    expect(entry('finance.settings.manage')).toMatchObject({ module: 'finance', sensitive: true, networkOnly: true });
  });

  it('permissões de aprovação (decisão 17) existem no catálogo e são sensíveis', () => {
    for (const code of APPROVAL_PERMISSION_CODES) {
      expect(entry(code), code).toBeDefined();
      expect(entry(code)?.sensitive, code).toBe(true);
      expect(isApprovalPermission(code)).toBe(true);
    }
    expect(isApprovalPermission('sales.write')).toBe(false);
    expect(isApprovalPermission('purchases.write')).toBe(false);
  });

  it('erros e auditoria sem repetição, com rótulos', () => {
    const codes = PROBLEM_CODES.map((p) => p.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
    for (const action of AUDIT_ACTIONS) expect(AUDIT_ACTION_LABELS[action].length, action).toBeGreaterThan(5);
  });
});

describe('rateios (2.4.3, 2.4.8, 2.4.10)', () => {
  it('maior resto fecha a soma e dá os centavos aos maiores restos', () => {
    const parts = allocateLargestRemainder(1000n, [1n, 1n, 1n]);
    expect(parts).toEqual([334n, 333n, 333n]);
    expect(parts.reduce((a, b) => a + b, 0n)).toBe(1000n);
    // 10,00 em pesos 150 e 50: 7,50 e 2,50
    expect(allocateLargestRemainder(1000n, [15000n, 5000n])).toEqual([750n, 250n]);
    // restos 0,6 e 0,4 → o cent vai ao primeiro (maior resto)
    expect(allocateLargestRemainder(1n, [3n, 2n])).toEqual([1n, 0n]);
    expect(allocateLargestRemainder(5n, [0n, 0n])).toEqual([5n, 0n]);
  });

  it('parcelas: os centavos que sobram ficam na primeira', () => {
    expect(splitInstallments(10000n, 3)).toEqual([3334n, 3333n, 3333n]);
    expect(splitInstallments(10000n, 1)).toEqual([10000n]);
    expect(() => splitInstallments(100n, 0)).toThrow();
  });

  it('percentual meio para cima e percentual efetivo', () => {
    expect(percentOfCents(10000n, '2.49')).toBe(249n);
    expect(percentOfCents(3333n, '2.49')).toBe(83n); // 82,99 → 83
    expect(effectiveDiscountPercent(1500n, 10000n)).toBe('15.00');
    expect(effectiveDiscountPercent(1n, 3n)).toBe('33.33');
    expect(effectiveDiscountPercent(0n, 0n)).toBe('0.00');
  });

  it('dose cancelada: proporcional, e a última leva o saldo do item', () => {
    // R$ 290,00 em 3 doses: 96,66 + 96,66 + 96,68
    expect(cancelledDosesValue(29000n, 3, 1)).toBe(9666n);
    expect(cancelledDosesValue(29000n - 9666n, 2, 1)).toBe(9667n);
    expect(cancelledDosesValue(9667n, 1, 1)).toBe(9667n);
    expect(() => cancelledDosesValue(100n, 1, 2)).toThrow();
  });

  it('valor a devolver = max(0, pago − devolvido − pendente − novo total)', () => {
    expect(refundDueCents(10000n, 0n, 0n, 6000n)).toBe(4000n);
    expect(refundDueCents(3000n, 0n, 0n, 6000n)).toBe(0n); // pagou pouco: nada a devolver
    expect(refundDueCents(10000n, 1000n, 2000n, 6000n)).toBe(1000n);
  });
});

describe('venda e pagamento (2.4.2 a 2.4.6)', () => {
  const vaccine = {
    itemKind: 'vaccine',
    itemId: UUID,
    beneficiaryPersonId: UUID2,
    quantity: 1,
    intent: 'immediate',
  } as const;

  it('vacina exige intenção (e o beneficiário na venda a pessoa); serviço não tem nenhum dos dois', () => {
    expect(SaleItemRequestSchema.safeParse(vaccine).success).toBe(true);
    // 0.6.0: o beneficiário é regra do pedido da venda (opcional na venda à empresa, decisão 9).
    const noBeneficiary = SaleCreateRequestSchema.safeParse({
      unitId: UUID,
      payerPersonId: UUID2,
      items: [{ ...vaccine, beneficiaryPersonId: null }],
    });
    expect(noBeneficiary.error?.issues[0]?.path).toEqual(['items', 0, 'beneficiaryPersonId']);
    expect(SaleItemRequestSchema.safeParse({ ...vaccine, intent: null }).success).toBe(false);
    expect(SaleItemRequestSchema.safeParse({ itemKind: 'service', itemId: UUID, quantity: 1 }).success).toBe(true);
    expect(
      SaleItemRequestSchema.safeParse({ itemKind: 'service', itemId: UUID, quantity: 1, intent: 'immediate' }).success,
    ).toBe(false);
  });

  it('o rascunho não aceita preço vindo do cliente', () => {
    const parsed = SaleCreateRequestSchema.parse({
      unitId: UUID,
      payerPersonId: UUID2,
      items: [{ ...vaccine, unitPrice: '0.01' }],
    });
    expect(parsed.items[0]).not.toHaveProperty('unitPrice');
    expect(SaleCreateRequestSchema.safeParse({ unitId: UUID, payerPersonId: UUID2, items: [] }).success).toBe(false);
  });

  it('pagamentos: troco, E2E do PIX, NSU e parcelas', () => {
    expect(SalePaymentCreateRequestSchema.safeParse({ method: 'cash', amount: '50.00', tendered: '100' }).success).toBe(
      true,
    );
    const shortCash = SalePaymentCreateRequestSchema.safeParse({ method: 'cash', amount: '50.00', tendered: '20' });
    expect(shortCash.error?.issues[0]?.path).toEqual(['tendered']);
    expect(SalePaymentCreateRequestSchema.safeParse({ method: 'pix', amount: '10', pixE2eId: E2E }).success).toBe(true);
    expect(SalePaymentCreateRequestSchema.safeParse({ method: 'pix', amount: '10', pixE2eId: 'abc' }).success).toBe(
      false,
    );
    expect(SalePaymentCreateRequestSchema.safeParse({ method: 'pix', amount: '0', pixE2eId: E2E }).success).toBe(false);
    const card = { method: 'credit_card', amount: '300', acquirerId: UUID, cardBrand: 'visa', nsu: '123456' } as const;
    expect(SalePaymentCreateRequestSchema.safeParse({ ...card, cardMode: 'credit', installments: 1 }).success).toBe(
      true,
    );
    expect(SalePaymentCreateRequestSchema.safeParse({ ...card, cardMode: 'credit', installments: 3 }).success).toBe(
      false,
    );
    expect(
      SalePaymentCreateRequestSchema.safeParse({ ...card, cardMode: 'installment_merchant', installments: 1 }).success,
    ).toBe(false);
    expect(
      SalePaymentCreateRequestSchema.safeParse({ ...card, cardMode: 'installment_merchant', installments: 13 }).success,
    ).toBe(false);
  });

  it('cancelamento: chave PIX só quando a devolução é por PIX ou transferência', () => {
    const base = {
      kind: 'cancellation',
      version: 1,
      items: [{ itemId: UUID, quantity: 1 }],
      reason: 'Cliente desistiu',
    } as const;
    const pix = { ...base, refundPlan: [{ paymentId: UUID2, method: 'pix', amount: '10' }] };
    expect(SaleRequestCreateRequestSchema.safeParse(pix).error?.issues[0]?.path).toEqual(['pixKey']);
    expect(SaleRequestCreateRequestSchema.safeParse({ ...pix, pixKey: 'pagador@exemplo.com' }).success).toBe(true);
    const cash = { ...base, refundPlan: [{ paymentId: UUID2, method: 'cash', amount: '10' }], pixKey: 'x@y.com' };
    expect(SaleRequestCreateRequestSchema.safeParse(cash).success).toBe(false);
    expect(SaleRefundRerouteRequestSchema.safeParse({ method: 'pix', reason: 'Chave errada' }).success).toBe(false);
  });

  it('preço sempre maior que zero', () => {
    const price = { itemKind: 'vaccine', itemId: UUID, unitId: null } as const;
    expect(SalePriceCreateRequestSchema.safeParse({ ...price, price: '150.00' }).success).toBe(true);
    expect(SalePriceCreateRequestSchema.safeParse({ ...price, price: '0' }).success).toBe(false);
  });
});

describe('financeiro da 4a', () => {
  it('conta bancária exige CNPJ e dados do banco; caixa e cofre exigem unidade e não têm banco', () => {
    expect(
      FinanceAccountCreateRequestSchema.safeParse({
        kind: 'bank',
        name: 'Conta principal',
        legalEntityId: UUID,
        bankCode: '001',
        branch: '1234-5',
        accountNumber: '12345-6',
      }).success,
    ).toBe(true);
    expect(FinanceAccountCreateRequestSchema.safeParse({ kind: 'bank', name: 'Sem CNPJ' }).success).toBe(false);
    expect(
      FinanceAccountCreateRequestSchema.safeParse({ kind: 'cash_register', name: 'Caixa 1', unitId: UUID }).success,
    ).toBe(true);
    expect(
      FinanceAccountCreateRequestSchema.safeParse({ kind: 'safe', name: 'Cofre', unitId: UUID, bankCode: '001' })
        .success,
    ).toBe(false);
    expect(
      FinanceAccountCreateRequestSchema.safeParse({ kind: 'transit', name: 'Trânsito', unitId: UUID }).success,
    ).toBe(false);
  });

  it('regra de taxa: faixa coerente com o modo', () => {
    const rule = { feePercent: '2.49', firstSettlementDays: 30, intervalDays: 30 };
    expect(
      CardFeeRuleCreateRequestSchema.safeParse({ ...rule, mode: 'debit', installmentsFrom: 1, installmentsTo: 1 })
        .success,
    ).toBe(true);
    expect(
      CardFeeRuleCreateRequestSchema.safeParse({ ...rule, mode: 'debit', installmentsFrom: 1, installmentsTo: 3 })
        .success,
    ).toBe(false);
    expect(
      CardFeeRuleCreateRequestSchema.safeParse({
        ...rule,
        mode: 'installment_merchant',
        installmentsFrom: 2,
        installmentsTo: 6,
      }).success,
    ).toBe(true);
    expect(
      CardFeeRuleCreateRequestSchema.safeParse({
        ...rule,
        mode: 'installment_merchant',
        installmentsFrom: 6,
        installmentsTo: 2,
      }).success,
    ).toBe(false);
    expect(
      CardFeeRuleCreateRequestSchema.safeParse({
        ...rule,
        feePercent: '101',
        mode: 'debit',
        installmentsFrom: 1,
        installmentsTo: 1,
      }).success,
    ).toBe(false);
  });

  it('livro-razão: todo tipo tem sinal; categorias do sistema sem repetição', () => {
    for (const kind of FINANCE_MOVEMENT_KINDS) expect(FINANCE_MOVEMENT_SIGNS[kind]).toBeDefined();
    const keys = FINANCE_SYSTEM_CATEGORIES.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('despesa do caixa exige categoria, descrição e comprovante', () => {
    expect(
      CashExpenseCreateRequestSchema.safeParse({
        amount: '25.00',
        categoryId: UUID,
        description: 'Motoboy',
        documentNumber: '123',
      }).success,
    ).toBe(true);
    expect(
      CashExpenseCreateRequestSchema.safeParse({ amount: '25.00', categoryId: UUID, description: 'Motoboy' }).success,
    ).toBe(false);
  });
});

describe('revisão da 4a (contratos 0.5.3)', () => {
  it('dinheiro com sinal: o sinal vale para o número inteiro', () => {
    expect(C.moneyToCents('-5.5')).toBe(-550n);
    expect(C.moneyToCents('-0.50')).toBe(-50n);
    expect(C.centsToMoney(C.moneyToCents('-12.34'))).toBe('-12.34');
    expect(C.moneyToCents('7.05')).toBe(705n);
  });

  it('chave PIX: só os formatos do DICT, na forma canônica', () => {
    const ok = (v: string) => C.PixKeySchema.parse(v);
    expect(ok(' Pagador@Exemplo.test ')).toBe('pagador@exemplo.test');
    expect(ok('529.982.247-25')).toBe('52998224725');
    expect(ok('+55 (82) 98765-4321')).toBe('+5582987654321');
    expect(ok('11.222.333/0001-81')).toBe('11222333000181');
    expect(ok('3F2504E0-4F89-41D3-9A0C-0305E82C3301')).toBe('3f2504e0-4f89-41d3-9a0c-0305e82c3301');
    for (const bad of ['observação qualquer', '(82) 98765-4321', '12345678901', '+1 555 0100'])
      expect(C.PixKeySchema.safeParse(bad).success).toBe(false);
  });

  it('sangria e suprimento exigem nota; o resumo aceita cancelamentos e diferenças de caixa', () => {
    expect(C.CashTransferCreateRequestSchema.safeParse({ amount: '10.00' }).success).toBe(false);
    expect(C.CashTransferCreateRequestSchema.parse({ amount: '10.00', note: 'Para o cofre' }).note).toBe(
      'Para o cofre',
    );
    expect(C.SalesSummaryGroupSchema.options).toEqual(expect.arrayContaining(['cancellations', 'cash_differences']));
    expect(
      C.SalesSummarySchema.safeParse({
        groupBy: 'cash_differences',
        rows: [{ key: 'x', label: 'Operadora', count: 1, total: '-5.00', refunded: null }],
        total: '-5.00',
      }).success,
    ).toBe(true);
  });
});
