import { describe, expect, it } from 'vitest';
import {
  AccountingClosingCreateRequestSchema,
  AccountingLossReviewRequestSchema,
  accountingMonths,
  AccountingStatementQuerySchema,
  type AccountingResultRow,
  accountingExportFileName,
  buildAccountingStatement,
  compareAccountingCodes,
  pairAccountingLines,
  suggestAccountingKey,
} from './accounting.js';
import { PERMISSION_CATALOG } from './permissions.js';

const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const account = (n: number, code: string, section: AccountingResultRow['account']['section'], deductible = true) => ({
  id: id(n),
  code,
  name: `Conta ${code}`,
  section,
  deductible,
});

describe('meses e escopo da DRE', () => {
  it('lista os meses atravessando o ano', () => {
    expect(accountingMonths('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(accountingMonths('2027-02', '2027-01')).toEqual([]);
  });

  it('exige um CNPJ ou a empresa, nunca os dois, e até doze meses', () => {
    const q = { from: '2026-12', to: '2027-01' };
    expect(AccountingStatementQuerySchema.safeParse({ ...q, legalEntityId: id(1) }).success).toBe(true);
    expect(AccountingStatementQuerySchema.safeParse({ ...q, company: '11222333' }).success).toBe(true);
    expect(AccountingStatementQuerySchema.safeParse(q).success).toBe(false);
    expect(AccountingStatementQuerySchema.safeParse({ ...q, legalEntityId: id(1), company: '11222333' }).success).toBe(
      false,
    );
    expect(
      AccountingStatementQuerySchema.safeParse({ company: '11222333', from: '2026-12', to: '2027-12' }).success,
    ).toBe(false);
    expect(
      AccountingStatementQuerySchema.safeParse({ company: '11222333', from: '2027-02', to: '2027-01' }).success,
    ).toBe(false);
    expect(
      AccountingStatementQuerySchema.safeParse({ company: '11222333', from: '2025-12', to: '2026-01' }).success,
    ).toBe(false);
  });
});

describe('DRE', () => {
  const rows: AccountingResultRow[] = [
    { account: account(1, '3.1.01', 'revenue'), month: '2027-01', balance: -100_000n },
    { account: account(2, '3.2.01', 'deduction'), month: '2027-01', balance: 5_000n },
    { account: account(3, '4.1.01', 'cost'), month: '2027-01', balance: 40_000n },
    { account: account(4, '5.1.10', 'expense', false), month: '2027-01', balance: 1_000n },
    { account: account(5, '5.1.2', 'expense'), month: '2027-02', balance: 20_000n },
    { account: account(6, '6.1.01', 'financial_income'), month: '2027-02', balance: -300n },
    { account: account(7, '6.2.01', 'financial_expense'), month: '2027-02', balance: 500n },
    { account: account(8, '7.1.01', 'income_tax', false), month: '2027-02', balance: 2_000n },
    // Balanço e mês de fora não entram.
    { account: account(9, '1.1.01', 'asset'), month: '2027-01', balance: 999n },
    { account: account(3, '4.1.01', 'cost'), month: '2026-12', balance: 777n },
  ];
  const dre = buildAccountingStatement(rows, ['2027-01', '2027-02'], true);
  const line = (key: string) => dre.lines.find((l) => l.key === key)!;

  it('acumula os subtotais por mês', () => {
    expect(line('revenue').amounts).toEqual(['1000.00', '0.00']);
    expect(line('net_revenue').amounts).toEqual(['950.00', '0.00']);
    expect(line('gross_profit').amounts).toEqual(['550.00', '0.00']);
    expect(line('operating_result').amounts).toEqual(['540.00', '-200.00']);
    expect(line('financial')).toMatchObject({ amounts: ['0.00', '-2.00'], total: '-2.00' });
    expect(line('before_taxes').amounts).toEqual(['540.00', '-202.00']);
    expect(line('result')).toMatchObject({ amounts: ['540.00', '-222.00'], total: '318.00' });
  });

  it('ordena as contas pelo código natural e soma o indedutível sem o IRPJ', () => {
    expect(line('expense').accounts.map((a) => a.code)).toEqual(['5.1.2', '5.1.10']);
    expect(line('expense').accounts[1]).toMatchObject({ deductible: false, total: '-10.00' });
    expect(dre.nondeductible).toEqual({ amounts: ['10.00', '0.00'], total: '10.00' });
  });

  it('compara códigos por número em cada nível', () => {
    expect(['1.10', '1.2', '1', '1.2.1'].sort(compareAccountingCodes)).toEqual(['1', '1.2', '1.2.1', '1.10']);
  });
});

describe('pares de débito e crédito', () => {
  const l = (name: string, amount: bigint) => ({ name, amount });
  it('casa primeiro os valores iguais e reparte o resto sem perder centavo', () => {
    const pairs = pairAccountingLines([l('a', 1000n), l('b', 333n), l('x', -700n), l('y', -333n), l('z', -300n)]);
    expect(pairs.map((p) => [p.debit.name, p.credit.name, p.amount])).toEqual([
      ['b', 'y', 333n],
      ['a', 'x', 700n],
      ['a', 'z', 300n],
    ]);
  });
  it('não gera par de lançamento vazio', () => {
    expect(pairAccountingLines([])).toEqual([]);
  });
});

describe('sugestão de conta', () => {
  it.each([
    ['Aluguel da sala', 'rent'],
    ['Energia elétrica', 'utilities_power'],
    ['Salários', 'payroll'],
    ['Marketing digital', 'marketing'],
    ['Resíduos de saúde', 'waste'],
    ['Seguro do imóvel', 'insurance'],
    ['Segurança patrimonial', 'security'],
    ['Outras', null],
  ])('%s', (name, key) => {
    expect(suggestAccountingKey(name)).toBe(key);
  });
  it('só vale a palavra inteira', () => {
    expect(suggestAccountingKey('Missão')).toBeNull();
    expect(suggestAccountingKey('Aluguéis')).toBe('rent');
  });
});

describe('pedidos', () => {
  it('a perda dedutível exige os dados do laudo; a indedutível, o motivo', () => {
    const ok = {
      decision: 'deductible',
      reportNumber: 'L-1',
      reportOn: '2027-01-10',
      authority: 'Vigilância Sanitária',
    };
    expect(AccountingLossReviewRequestSchema.safeParse(ok).success).toBe(true);
    const missing = AccountingLossReviewRequestSchema.safeParse({ decision: 'deductible' });
    expect(missing.error?.issues.map((i) => i.path.join('.'))).toEqual(['reportNumber', 'reportOn', 'authority']);
    expect(AccountingLossReviewRequestSchema.safeParse({ decision: 'nondeductible' }).success).toBe(false);
    expect(
      AccountingLossReviewRequestSchema.safeParse({ decision: 'nondeductible', note: 'Laudo ilegível' }).success,
    ).toBe(true);
  });
  it('o fechamento recusa aviso desconhecido', () => {
    expect(
      AccountingClosingCreateRequestSchema.safeParse({ month: '2026-12', acknowledged: ['qualquer'] }).success,
    ).toBe(false);
    expect(AccountingClosingCreateRequestSchema.parse({ month: '2026-12' })).toEqual({
      month: '2026-12',
      acknowledged: [],
      note: null,
    });
  });
  it('nomeia o arquivo sem dado pessoal', () => {
    expect(accountingExportFileName('11222333', '2026-12', 'xlsx', true)).toBe(
      'diario-contabil_11222333_2026-12_provisorio.xlsx',
    );
  });
});

it('as permissões do Contábil são só de rede e sensíveis', () => {
  const codes = PERMISSION_CATALOG.filter((p) => p.module === 'accounting');
  expect(codes.map((p) => p.code)).toEqual(['accounting.read', 'accounting.manage', 'accounting.close']);
  expect(codes.every((p) => p.networkOnly && p.sensitive)).toBe(true);
});
