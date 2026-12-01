import { describe, expect, it } from 'vitest';
import {
  AUDIT_ACTION_LABELS,
  CompetenceSchema,
  FINANCE_COUNTERPARTY_KIND_LABELS,
  FINANCE_SYSTEM_CATEGORIES,
  FINANCE_TITLE_ORIGIN_LABELS,
  firstDayAfter,
  IntercompanyClosingCreateSchema,
  IntercompanyClosingReverseSchema,
  intercompanyAmountCents,
  IntercompanySettingsUpdateSchema,
  isNetworkOnlyPermission,
  PERMISSION_CATALOG,
  PROBLEM_CODES,
  SALE_INCOME_CATEGORY_KEYS,
} from './index.js';

describe('M10c (ADR-0030): operações entre CNPJs', () => {
  it('o valor da linha é round(doses × custo, 2) + doses × taxa, com o sinal do estorno', () => {
    expect(intercompanyAmountCents(1, '12.3450', '0.00')).toBe(1235n);
    expect(intercompanyAmountCents(1, '12.3449', '0.00')).toBe(1234n);
    expect(intercompanyAmountCents(3, '10.0000', '2.50')).toBe(3750n);
    expect(intercompanyAmountCents(-1, '12.3450', '1.00')).toBe(-1335n);
    expect(intercompanyAmountCents(5, '0.0000', '0.00')).toBe(0n);
  });

  it('o mês de competência é AAAA-MM, e o mês seguinte vira o ano', () => {
    expect(CompetenceSchema.safeParse('2026-11').success).toBe(true);
    for (const bad of ['2026-13', '2026-1', '26-11', '2026-11-01'])
      expect(CompetenceSchema.safeParse(bad).success).toBe(false);
    expect(firstDayAfter('2026-11')).toBe('2026-12-01');
    expect(firstDayAfter('2026-12')).toBe('2027-01-01');
  });

  it('a configuração pede a chave ou a taxa, com a taxa até R$ 1.000,00', () => {
    expect(IntercompanySettingsUpdateSchema.safeParse({ version: 0 }).success).toBe(false);
    expect(IntercompanySettingsUpdateSchema.safeParse({ version: 0, crossEntityEnabled: true }).success).toBe(true);
    expect(IntercompanySettingsUpdateSchema.safeParse({ version: 1, feePerDose: '2.5' }).success).toBe(true);
    expect(IntercompanySettingsUpdateSchema.safeParse({ version: 1, feePerDose: '1000.01' }).success).toBe(false);
    expect(IntercompanySettingsUpdateSchema.safeParse({ version: 1, feePerDose: '-1.00' }).success).toBe(false);
  });

  it('o fechamento pede o mês e o vencimento; o estorno, a versão e o motivo', () => {
    expect(IntercompanyClosingCreateSchema.safeParse({ competence: '2026-11', dueOn: '2026-12-10' }).success).toBe(
      true,
    );
    expect(IntercompanyClosingCreateSchema.safeParse({ competence: '2026-11' }).success).toBe(false);
    expect(IntercompanyClosingReverseSchema.safeParse({ version: 1, reason: 'ok' }).success).toBe(false);
    expect(IntercompanyClosingReverseSchema.safeParse({ version: 1, reason: 'Fechado antes da hora' }).success).toBe(
      true,
    );
  });

  it('a permissão nova é sensível e só de rede; as origens, contrapartes e ações têm rótulo', () => {
    const close = PERMISSION_CATALOG.find((p) => p.code === 'finance.intercompany.close');
    expect(close).toMatchObject({ module: 'finance', sensitive: true, networkOnly: true });
    expect(isNetworkOnlyPermission('finance.intercompany.close')).toBe(true);
    expect(FINANCE_TITLE_ORIGIN_LABELS.intercompany).toBeTruthy();
    expect(FINANCE_COUNTERPARTY_KIND_LABELS.legal_entity).toBeTruthy();
    expect(FINANCE_SYSTEM_CATEGORIES.map((c) => c.key)).toEqual(
      expect.arrayContaining(['intercompany_income', 'intercompany_expense']),
    );
    // A receita do acerto é só do fechamento: a receita extra do caixa e a receita recebida não a aceitam.
    expect(SALE_INCOME_CATEGORY_KEYS).toContain('intercompany_income');
    for (const action of [
      'intercompany.settings_changed',
      'intercompany.closed',
      'intercompany.closing_reversed',
    ] as const) {
      expect(AUDIT_ACTION_LABELS[action]).toBeTruthy();
    }
    const codes = PROBLEM_CODES.map((p) => p.code as string);
    for (const code of [
      'stock.transfer_nfe_issuer_mismatch',
      'stock.transfer_nfe_duplicate',
      'stock.transfer_other_entity',
      'intercompany.month_open',
      'intercompany.already_closed',
      'intercompany.nothing_to_close',
      'intercompany.closing_state',
      'intercompany.closing_settled',
      'intercompany.self_reversal',
      'intercompany.no_unit',
    ]) {
      expect(codes).toContain(code);
    }
  });
});
