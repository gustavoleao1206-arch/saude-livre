import { z } from 'zod';
import { CnpjValueSchema } from './br.js';
import {
  ActiveStatusSchema,
  cleanText,
  CursorQuerySchema,
  listOf,
  nullableFormField,
  pageOf,
  PersonStampSchema,
  ReasonStampSchema,
  searchText,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { FinanceAccountKindSchema, FinanceCategoryDirectionSchema, SignedMoneyValueSchema } from './finance.js';
import { FISCAL_EXPORT_MONTH_PATTERN } from './fiscal-export.js';
import { centsToMoney, moneyToCents, MoneyValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';
import { StockAttachmentSchema, StockDisposalDestinationSchema } from './stock-sanitary.js';
import { StockLossReasonSchema } from './stock.js';

/*
 * (0.75.0, ADR-0056) Contábil: partidas dobradas a partir dos fatos dos outros módulos, DRE por CNPJ e da empresa, e o
 * fechamento do mês. O mês aberto é calculado na hora; o fechado é gravado. Ver: `accounting.read`; cadastros e
 * conferências: `accounting.manage`; fechar e reabrir: `accounting.close`. As três são só de rede, com MFA. Nenhuma leitura
 * traz paciente nem cliente pessoa física.
 */

// ---------------------------------------------------------------- mês e escopo

/** O primeiro mês que o Contábil aceita: o CRM não tem movimento de antes. */
export const ACCOUNTING_EARLIEST_MONTH = '2026-01';
export const AccountingMonthSchema = z
  .string({ error: 'Informe o mês' })
  .trim()
  .regex(FISCAL_EXPORT_MONTH_PATTERN, 'Use o mês no formato AAAA-MM')
  .refine((month) => month >= ACCOUNTING_EARLIEST_MONTH, 'O Contábil começa em janeiro de 2026');
/** Meses numa consulta da DRE. */
export const ACCOUNTING_MAX_MONTHS = 12;

/** Os meses de `from` a `to`, em ordem (vazio se `from` vier depois). */
export const accountingMonths = (from: string, to: string): string[] => {
  const months: string[] = [];
  for (let month = from; month <= to && months.length < 600; month = nextAccountingMonth(month)) months.push(month);
  return months;
};
export const nextAccountingMonth = (month: string): string => {
  const [year, mon] = month.split('-').map(Number) as [number, number];
  return mon === 12 ? `${String(year + 1)}-01` : `${String(year)}-${String(mon + 1).padStart(2, '0')}`;
};

/** A raiz do CNPJ: a empresa, com a Matriz e as filiais. */
export const CompanyRootSchema = z
  .string({ error: 'Selecione a empresa' })
  .trim()
  .regex(/^[0-9A-Z]{8}$/, 'Selecione a empresa');
/** Um CNPJ, ou a empresa inteira pela raiz do CNPJ. Exatamente um dos dois. */
export const accountingScopeFields = {
  legalEntityId: z.uuid({ error: 'Selecione o CNPJ' }).optional(),
  company: CompanyRootSchema.optional(),
};
export const oneAccountingScope = (value: { legalEntityId?: string; company?: string }, ctx: z.RefinementCtx): void => {
  if ((value.legalEntityId === undefined) === (value.company === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['legalEntityId'], message: 'Escolha um CNPJ ou a empresa inteira' });
  }
};

export const AccountingLegalEntitySchema = z.object({
  id: UuidSchema,
  cnpj: CnpjValueSchema,
  name: z.string(),
  branch: z.enum(['matriz', 'filial']),
});
export type AccountingLegalEntity = z.infer<typeof AccountingLegalEntitySchema>;

// ---------------------------------------------------------------- plano de contas

export const ACCOUNTING_SECTIONS = [
  'asset',
  'liability',
  'equity',
  'revenue',
  'deduction',
  'cost',
  'expense',
  'other_income',
  'financial_income',
  'financial_expense',
  'income_tax',
] as const;
export const AccountingSectionSchema = z.enum(ACCOUNTING_SECTIONS, { error: 'Selecione o grupo' });
export type AccountingSection = z.infer<typeof AccountingSectionSchema>;
export const ACCOUNTING_SECTION_LABELS: Record<AccountingSection, string> = {
  asset: 'Ativo',
  liability: 'Passivo',
  equity: 'Patrimônio líquido',
  revenue: 'Receita bruta',
  deduction: 'Deduções da receita',
  cost: 'Custo dos serviços prestados',
  expense: 'Despesas operacionais',
  other_income: 'Outras receitas',
  financial_income: 'Receitas financeiras',
  financial_expense: 'Despesas financeiras',
  income_tax: 'IRPJ e CSLL',
};
/** Seções de balanço: o saldo passa de um mês para o outro. As demais são de resultado. */
export const ACCOUNTING_BALANCE_SECTIONS: readonly AccountingSection[] = ['asset', 'liability', 'equity'];
export const isBalanceSection = (section: AccountingSection): boolean => ACCOUNTING_BALANCE_SECTIONS.includes(section);
/** Seções em que a marca dedutível ou indedutível faz sentido. */
export const DEDUCTIBLE_SECTIONS: readonly AccountingSection[] = [
  'deduction',
  'cost',
  'expense',
  'financial_expense',
  'income_tax',
];

/** Código da conta: níveis separados por ponto ("5.1.02.03"). */
export const ACCOUNTING_CODE_PATTERN = /^\d{1,4}(\.\d{1,6}){0,6}$/;
const AccountingCodeSchema = z
  .string({ error: 'Informe o código' })
  .trim()
  .max(30, 'Até 30 caracteres')
  .regex(ACCOUNTING_CODE_PATTERN, 'Use números separados por ponto (ex.: 5.1.02.03)');

export const AccountingAccountSchema = z
  .object({
    id: UuidSchema,
    code: z.string(),
    name: z.string(),
    section: AccountingSectionSchema,
    parentId: UuidSchema.nullable(),
    /** Recebe lançamento (falso: é um grupo). */
    postable: z.boolean(),
    deductible: z.boolean(),
    /** Usada pelas regras automáticas: não se inativa. */
    automatic: z.boolean(),
    /** Espera classificação: o fechamento do mês cobra o que cair nela. */
    unclassified: z.boolean(),
    /** O grupo que aceita conta criada pela rede. */
    acceptsAccounts: z.boolean(),
    status: ActiveStatusSchema,
    version: z.number().int().min(1),
  })
  .meta({ id: 'AccountingAccount' });
export type AccountingAccount = z.infer<typeof AccountingAccountSchema>;
/** `GET /accounting/accounts` (`accounting.read`): o plano inteiro, na ordem do código. */
export const AccountingAccountListSchema = listOf(AccountingAccountSchema).meta({ id: 'AccountingAccountList' });
export type AccountingAccountList = z.infer<typeof AccountingAccountListSchema>;

/** `POST /accounting/accounts` (`accounting.manage`): conta nova dentro de um grupo, que dá a seção. */
export const AccountingAccountCreateRequestSchema = z
  .object({
    parentId: z.uuid({ error: 'Selecione o grupo' }),
    code: AccountingCodeSchema,
    name: cleanText(2, 120),
    deductible: z.boolean({ error: 'Informe se é dedutível' }).default(true),
  })
  .meta({ id: 'AccountingAccountCreateRequest' });
export type AccountingAccountCreateRequest = z.input<typeof AccountingAccountCreateRequestSchema>;

/** `PATCH /accounting/accounts/:id` (`accounting.manage`). */
export const AccountingAccountUpdateRequestSchema = z
  .object({
    code: AccountingCodeSchema.optional(),
    name: cleanText(2, 120).optional(),
    deductible: z.boolean().optional(),
    status: ActiveStatusSchema.optional(),
    version: VersionSchema,
  })
  .meta({ id: 'AccountingAccountUpdateRequest' });
export type AccountingAccountUpdateRequest = z.input<typeof AccountingAccountUpdateRequestSchema>;

export const AccountingAccountRefSchema = z.object({ id: UuidSchema, code: z.string(), name: z.string() });
export type AccountingAccountRef = z.infer<typeof AccountingAccountRefSchema>;

// ---------------------------------------------------------------- centros de custo

export const AccountingCostCenterSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    /** O centro de custo da unidade, criado sozinho; nulo nos demais. */
    unitId: UuidSchema.nullable(),
    status: ActiveStatusSchema,
    version: z.number().int().min(1),
  })
  .meta({ id: 'AccountingCostCenter' });
export type AccountingCostCenter = z.infer<typeof AccountingCostCenterSchema>;
export const AccountingCostCenterListSchema = listOf(AccountingCostCenterSchema).meta({
  id: 'AccountingCostCenterList',
});
export type AccountingCostCenterList = z.infer<typeof AccountingCostCenterListSchema>;
export const AccountingCostCenterCreateRequestSchema = z
  .object({ name: cleanText(2, 80) })
  .meta({ id: 'AccountingCostCenterCreateRequest' });
export type AccountingCostCenterCreateRequest = z.input<typeof AccountingCostCenterCreateRequestSchema>;
export const AccountingCostCenterUpdateRequestSchema = z
  .object({ name: cleanText(2, 80).optional(), status: ActiveStatusSchema.optional(), version: VersionSchema })
  .meta({ id: 'AccountingCostCenterUpdateRequest' });
export type AccountingCostCenterUpdateRequest = z.input<typeof AccountingCostCenterUpdateRequestSchema>;

// ---------------------------------------------------------------- vínculos

/**
 * Sugestão de conta pelo nome da categoria (sem acento, em minúsculas): a primeira palavra encontrada vale. A pessoa
 * confere e aplica; nada é vinculado sozinho.
 */
export const ACCOUNTING_CATEGORY_HINTS: readonly { key: string; words: readonly string[] }[] = [
  { key: 'income_tax_irpj', words: ['irpj'] },
  { key: 'income_tax_csll', words: ['csll'] },
  { key: 'tax_iss', words: ['iss', 'issqn'] },
  { key: 'tax_cbs_ibs', words: ['cbs', 'ibs'] },
  { key: 'tax_pis_cofins', words: ['pis', 'cofins'] },
  { key: 'payroll_charges', words: ['fgts', 'inss', 'encargo', 'encargos'] },
  { key: 'payroll_benefits', words: ['beneficio', 'beneficios', 'vale transporte', 'vale refeicao', 'plano de saude'] },
  { key: 'payroll_nursing', words: ['enfermagem', 'enfermeira', 'enfermeiro', 'vacinador', 'vacinadora'] },
  {
    key: 'payroll',
    words: ['salario', 'salarios', 'folha', 'pro labore', 'prolabore', 'ferias', '13o', 'decimo terceiro'],
  },
  { key: 'cold_chain', words: ['cadeia de frio', 'camara fria', 'refrigerador', 'calibracao', 'termometro'] },
  { key: 'waste', words: ['residuo', 'residuos', 'incineracao', 'lixo hospitalar'] },
  { key: 'rent', words: ['aluguel', 'alugueis', 'condominio', 'iptu', 'locacao'] },
  { key: 'utilities_power', words: ['energia', 'luz', 'equatorial', 'gerador'] },
  { key: 'utilities_water', words: ['agua', 'saneamento', 'brk', 'casal'] },
  { key: 'cleaning', words: ['limpeza', 'higiene', 'dedetizacao'] },
  { key: 'security', words: ['seguranca', 'vigilancia', 'alarme', 'monitoramento'] },
  { key: 'maintenance', words: ['manutencao', 'reforma', 'reparo', 'conserto'] },
  { key: 'accountant', words: ['contador', 'contabilidade', 'contabil'] },
  { key: 'legal_services', words: ['advogado', 'advocacia', 'juridico', 'honorarios'] },
  { key: 'software', words: ['sistema', 'sistemas', 'software', 'hospedagem', 'assinatura', 'licenca de uso'] },
  { key: 'telecom', words: ['internet', 'telefone', 'telefonia', 'celular'] },
  { key: 'office_supplies', words: ['escritorio', 'papelaria', 'material de expediente', 'grafica', 'copa'] },
  { key: 'insurance', words: ['seguro', 'seguros'] },
  { key: 'permits', words: ['alvara', 'licenca', 'taxa municipal', 'vigilancia sanitaria', 'conselho', 'coren'] },
  { key: 'freight', words: ['frete', 'transporte', 'motoboy', 'combustivel', 'entrega'] },
  { key: 'marketing', words: ['marketing', 'publicidade', 'propaganda', 'anuncio', 'anuncios', 'midia'] },
  { key: 'gifts', words: ['brinde', 'brindes', 'presente', 'doacao'] },
  { key: 'bank_fees', words: ['tarifa', 'tarifas', 'banco', 'bancaria', 'bancarias', 'iof'] },
  { key: 'interest_expense', words: ['juros'] },
  { key: 'fines', words: ['multa', 'multas'] },
  { key: 'fixed_assets', words: ['equipamento', 'equipamentos', 'imobilizado', 'movel', 'moveis', 'computador'] },
];
const plainName = (name: string): string =>
  ` ${name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `;
/** A chave da conta sugerida para a categoria de despesa, ou nulo. */
export const suggestAccountingKey = (categoryName: string): string | null => {
  const name = plainName(categoryName);
  return ACCOUNTING_CATEGORY_HINTS.find((hint) => hint.words.some((word) => name.includes(` ${word} `)))?.key ?? null;
};

/** (ADR-0058) Os grupos que não aceitam conta da rede: o custo numa conta própria ficaria sem bem, sem depreciação e sem aviso. */
export const ACCOUNTING_CLOSED_GROUPS: readonly string[] = ['group_fixed_assets'];
/** As contas de controle que uma categoria pode apontar: o reembolso do fornecedor e a compra de um bem entram por uma categoria. */
export const ACCOUNTING_CATEGORY_CONTROL_KEYS: readonly string[] = ['supplier_returns', 'fixed_assets'];

const mappingFields = {
  /** A conta escolhida; nula quando vale o padrão. */
  account: AccountingAccountRefSchema.nullable(),
  /** A conta que os lançamentos usam hoje. */
  effective: AccountingAccountRefSchema,
  costCenter: z.object({ id: UuidSchema, name: z.string() }).nullable(),
};
export const AccountingMappingsSchema = z
  .object({
    categories: z.array(
      z.object({
        id: UuidSchema,
        name: z.string(),
        parentName: z.string().nullable(),
        direction: FinanceCategoryDirectionSchema,
        status: ActiveStatusSchema,
        ...mappingFields,
        /** Cai em conta "a classificar": o fechamento cobra. */
        unclassified: z.boolean(),
        suggestion: AccountingAccountRefSchema.nullable(),
      }),
    ),
    financeAccounts: z.array(
      z.object({
        id: UuidSchema,
        name: z.string(),
        kind: FinanceAccountKindSchema,
        legalEntityName: z.string(),
        status: ActiveStatusSchema,
        account: mappingFields.account,
        effective: mappingFields.effective,
      }),
    ),
  })
  .meta({ id: 'AccountingMappings' });
export type AccountingMappings = z.infer<typeof AccountingMappingsSchema>;

export const ACCOUNTING_MAPPING_BATCH = 200;
/** `PUT /accounting/mappings` (`accounting.manage`): grava os vínculos enviados; conta nula volta ao padrão. */
export const AccountingMappingsUpdateRequestSchema = z
  .object({
    items: z
      .array(
        z.object({
          target: z.enum(['category', 'finance_account']),
          id: z.uuid({ error: 'Item inválido' }),
          accountId: z.uuid({ error: 'Selecione a conta' }).nullable(),
          /** Só na categoria; nulo: o centro de custo da unidade do lançamento. */
          costCenterId: z.uuid({ error: 'Selecione o centro de custo' }).nullable().default(null),
        }),
      )
      .min(1, 'Nada para gravar')
      .max(ACCOUNTING_MAPPING_BATCH, `Até ${ACCOUNTING_MAPPING_BATCH} vínculos por vez`)
      .refine((items) => new Set(items.map((i) => `${i.target}:${i.id}`)).size === items.length, 'Item repetido'),
  })
  .meta({ id: 'AccountingMappingsUpdateRequest' });
export type AccountingMappingsUpdateRequest = z.input<typeof AccountingMappingsUpdateRequestSchema>;

// ---------------------------------------------------------------- contexto e data de início

/** `GET /accounting/context` (`accounting.read`): o que todas as telas do Contábil precisam para abrir. */
export const AccountingContextSchema = z
  .object({
    /** O primeiro mês do Contábil. */
    startMonth: z.string(),
    /** Muda até o primeiro fechamento valendo. */
    startLocked: z.boolean(),
    firstOpenMonth: z.string(),
    lastClosedMonth: z.string().nullable(),
    currentMonth: z.string(),
    companies: z.array(
      z.object({ root: z.string(), name: z.string(), legalEntities: z.array(AccountingLegalEntitySchema) }),
    ),
    costCenters: z.array(AccountingCostCenterSchema),
  })
  .meta({ id: 'AccountingContext' });
export type AccountingContext = z.infer<typeof AccountingContextSchema>;
/** `PUT /accounting/settings` (`accounting.manage`): até o primeiro fechamento. */
export const AccountingSettingsUpdateRequestSchema = z
  .object({ startMonth: AccountingMonthSchema })
  .meta({ id: 'AccountingSettingsUpdateRequest' });
export type AccountingSettingsUpdateRequest = z.input<typeof AccountingSettingsUpdateRequestSchema>;

// ---------------------------------------------------------------- DRE

export const ACCOUNTING_STATEMENT_LINES = [
  { key: 'revenue', label: 'Receita bruta', sections: ['revenue'] },
  { key: 'deduction', label: 'Deduções da receita', sections: ['deduction'] },
  { key: 'net_revenue', label: 'Receita líquida', total: true },
  { key: 'cost', label: 'Custo dos serviços prestados', sections: ['cost'] },
  { key: 'gross_profit', label: 'Lucro bruto', total: true },
  { key: 'expense', label: 'Despesas operacionais', sections: ['expense'] },
  { key: 'other_income', label: 'Outras receitas', sections: ['other_income'] },
  { key: 'operating_result', label: 'Resultado antes do financeiro', total: true },
  { key: 'financial', label: 'Resultado financeiro', sections: ['financial_income', 'financial_expense'] },
  { key: 'before_taxes', label: 'Resultado antes do IRPJ e da CSLL', total: true },
  { key: 'income_tax', label: 'IRPJ e CSLL', sections: ['income_tax'] },
  { key: 'result', label: 'Resultado do período', total: true },
] as const satisfies readonly (
  { key: string; label: string; sections: readonly AccountingSection[] } | { key: string; label: string; total: true }
)[];
export type AccountingStatementLineKey = (typeof ACCOUNTING_STATEMENT_LINES)[number]['key'];
const StatementKeySchema = z.enum(
  ACCOUNTING_STATEMENT_LINES.map((l) => l.key) as [AccountingStatementLineKey, ...AccountingStatementLineKey[]],
);

/** Um valor por mês da consulta e o total. O que aumenta o resultado é positivo; o que diminui, negativo. */
const statementAmounts = { amounts: z.array(SignedMoneyValueSchema), total: SignedMoneyValueSchema };
export const AccountingStatementSchema = z
  .object({
    months: z.array(z.string()),
    /** Algum mês da consulta ainda está aberto: os valores podem mudar. */
    provisional: z.boolean(),
    lines: z.array(
      z.object({
        key: StatementKeySchema,
        label: z.string(),
        isTotal: z.boolean(),
        ...statementAmounts,
        accounts: z.array(AccountingAccountRefSchema.extend({ deductible: z.boolean(), ...statementAmounts })),
      }),
    ),
    /** Custos e despesas indedutíveis antes do IRPJ e da CSLL (positivo: somam na base do Lucro Real). */
    nondeductible: z.object(statementAmounts),
  })
  .meta({ id: 'AccountingStatement' });
export type AccountingStatement = z.infer<typeof AccountingStatementSchema>;

export const AccountingStatementQuerySchema = z
  .object({
    ...accountingScopeFields,
    from: AccountingMonthSchema,
    to: AccountingMonthSchema,
    costCenterId: z.uuid({ error: 'Selecione o centro de custo' }).optional(),
  })
  .superRefine((q, ctx) => {
    oneAccountingScope(q, ctx);
    if (q.from > q.to) {
      ctx.addIssue({ code: 'custom', path: ['to'], message: 'O fim deve ser igual ou posterior ao início' });
    } else if (accountingMonths(q.from, q.to).length > ACCOUNTING_MAX_MONTHS) {
      ctx.addIssue({ code: 'custom', path: ['to'], message: `Até ${String(ACCOUNTING_MAX_MONTHS)} meses por vez` });
    }
  });
export type AccountingStatementQuery = z.infer<typeof AccountingStatementQuerySchema>;

/**
 * Saldo de uma conta de resultado num mês: débito menos crédito, em centavos. A marca dedutível é a da época: a conta que mudou
 * de marca traz uma linha para cada uma, e o mês fechado não muda.
 */
export interface AccountingResultRow {
  readonly account: AccountingAccountRef & { section: AccountingSection; deductible: boolean };
  readonly month: string;
  readonly balance: bigint;
}

/** O IRPJ e a CSLL já ficam depois do resultado antes deles: não somam no total indedutível. */
const NONDEDUCTIBLE_SECTIONS: readonly AccountingSection[] = DEDUCTIBLE_SECTIONS.filter((s) => s !== 'income_tax');

/** Monta a DRE a partir dos saldos das contas de resultado (a mesma conta na API e na API fictícia). */
export const buildAccountingStatement = (
  rows: readonly AccountingResultRow[],
  months: readonly string[],
  provisional: boolean,
): AccountingStatement => {
  const index = new Map(months.map((month, i) => [month, i]));
  const zero = (): bigint[] => months.map(() => 0n);
  const sum = (values: readonly bigint[]): bigint => values.reduce((a, b) => a + b, 0n);
  const view = (values: readonly bigint[]) => ({
    amounts: values.map(centsToMoney),
    total: centsToMoney(sum(values)),
  });
  const accounts = new Map<string, { ref: AccountingResultRow['account']; values: bigint[] }>();
  const nondeductible = zero();
  for (const row of rows) {
    const at = index.get(row.month);
    if (at === undefined || isBalanceSection(row.account.section)) continue;
    const values = accounts.get(row.account.id)?.values ?? zero();
    // Crédito aumenta o resultado; débito diminui.
    values[at] = values[at]! - row.balance;
    accounts.set(row.account.id, { ref: row.account, values });
    if (!row.account.deductible && NONDEDUCTIBLE_SECTIONS.includes(row.account.section)) {
      nondeductible[at] = nondeductible[at]! + row.balance;
    }
  }
  const ordered = [...accounts.values()]
    .filter((a) => a.values.some((v) => v !== 0n))
    .sort((a, b) => compareAccountingCodes(a.ref.code, b.ref.code));
  const running = zero();
  const lines = ACCOUNTING_STATEMENT_LINES.map((line) => {
    if ('total' in line) return { key: line.key, label: line.label, isTotal: true, ...view(running), accounts: [] };
    const mine = ordered.filter((a) => (line.sections as readonly AccountingSection[]).includes(a.ref.section));
    const values = zero();
    for (const a of mine) {
      a.values.forEach((v, i) => {
        values[i] = values[i]! + v;
        running[i] = running[i]! + v;
      });
    }
    return {
      key: line.key,
      label: line.label,
      isTotal: false,
      ...view(values),
      accounts: mine.map((a) => ({
        id: a.ref.id,
        code: a.ref.code,
        name: a.ref.name,
        deductible: a.ref.deductible,
        ...view(a.values),
      })),
    };
  });
  return { months: [...months], provisional, lines, nondeductible: view(nondeductible) };
};

/** Ordem natural dos códigos: "1.2" antes de "1.10". */
export const compareAccountingCodes = (a: string, b: string): number => {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? -1) - (right[i] ?? -1);
    if (diff !== 0) return diff;
  }
  return 0;
};

// ---------------------------------------------------------------- lançamentos

export const ACCOUNTING_ENTRY_KINDS = [
  'opening',
  'sale_payment',
  'sale_payment_undone',
  'sale_refund',
  'sale_refund_undone',
  'refund_execution',
  'sale_revenue',
  'card_fee',
  'card_fee_undone',
  'cash_expense',
  'cash_income',
  'cash_reversal',
  'cash_difference',
  'finance_opening',
  'finance_transfer',
  'title',
  'title_written_off',
  'settlement',
  'settlement_reversed',
  'stock_movement',
  'stock_cost_adjustment',
  'stock_transfer_lost',
  'stock_loss_deductible',
  'consumable_movement',
  'consumable_transfer_lost',
  // 0.76.0 (ADR-0057 §3): a apuração de CBS e IBS fechada.
  'tax_assessment',
  // 0.77.0 (ADR-0058): o bem que já era da empresa, a depreciação do mês, a mudança de CNPJ e a baixa.
  'fixed_asset',
  'depreciation',
  'fixed_asset_move',
  'fixed_asset_disposal',
] as const;
export const AccountingEntryKindSchema = z.enum(ACCOUNTING_ENTRY_KINDS);
export type AccountingEntryKind = z.infer<typeof AccountingEntryKindSchema>;
export const ACCOUNTING_ENTRY_KIND_LABELS: Record<AccountingEntryKind, string> = {
  opening: 'Saldo de implantação',
  sale_payment: 'Recebimento de cliente',
  sale_payment_undone: 'Recebimento desfeito',
  sale_refund: 'Devolução ao cliente',
  sale_refund_undone: 'Devolução desfeita',
  refund_execution: 'Pagamento da devolução',
  sale_revenue: 'Receita',
  card_fee: 'Taxa do cartão',
  card_fee_undone: 'Taxa do cartão desfeita',
  cash_expense: 'Despesa do caixa',
  cash_income: 'Receita extra do caixa',
  cash_reversal: 'Estorno no caixa',
  cash_difference: 'Diferença de caixa',
  finance_opening: 'Saldo inicial da conta',
  finance_transfer: 'Transferência entre contas',
  title: 'Conta a pagar ou a receber',
  title_written_off: 'Abatimento',
  settlement: 'Baixa',
  settlement_reversed: 'Baixa estornada',
  stock_movement: 'Estoque de vacinas',
  stock_cost_adjustment: 'Custo do estoque informado',
  stock_transfer_lost: 'Vacina perdida na transferência',
  stock_loss_deductible: 'Perda comprovada por laudo',
  consumable_movement: 'Estoque de insumos',
  consumable_transfer_lost: 'Insumo perdido na transferência',
  tax_assessment: 'Apuração de CBS e IBS',
  fixed_asset: 'Bem do imobilizado',
  depreciation: 'Depreciação',
  fixed_asset_move: 'Mudança de unidade do bem',
  fixed_asset_disposal: 'Baixa de imobilizado',
};

export const AccountingEntryLineSchema = z.object({
  account: AccountingAccountRefSchema,
  costCenter: z.object({ id: UuidSchema, name: z.string() }).nullable(),
  debit: MoneyValueSchema.nullable(),
  credit: MoneyValueSchema.nullable(),
});
export type AccountingEntryLine = z.infer<typeof AccountingEntryLineSchema>;
export const AccountingEntrySchema = z
  .object({
    /** Identifica o lançamento na lista (no mês aberto ele ainda não tem número). */
    key: z.string(),
    /** Número do diário do CNPJ; nulo enquanto o mês está aberto. */
    number: z.number().int().min(1).nullable(),
    kind: AccountingEntryKindSchema,
    /** A data contábil. */
    postedOn: IsoDateSchema,
    /** A data do fato, quando é de um mês que já estava fechado. */
    factOn: IsoDateSchema.nullable(),
    legalEntity: AccountingLegalEntitySchema,
    description: z.string(),
    document: z.string().nullable(),
    total: MoneyValueSchema,
    lines: z.array(AccountingEntryLineSchema).min(1),
  })
  .meta({ id: 'AccountingEntry' });
export type AccountingEntry = z.infer<typeof AccountingEntrySchema>;
export const AccountingEntryPageSchema = pageOf(AccountingEntrySchema).meta({ id: 'AccountingEntryPage' });
export type AccountingEntryPage = z.infer<typeof AccountingEntryPageSchema>;

/** `GET /accounting/entries` (`accounting.read`; cursor): o diário do mês; com a conta, o razão dela. */
export const AccountingEntryQuerySchema = CursorQuerySchema.extend({
  ...accountingScopeFields,
  month: AccountingMonthSchema,
  accountId: z.uuid({ error: 'Selecione a conta' }).optional(),
  costCenterId: z.uuid({ error: 'Selecione o centro de custo' }).optional(),
  kind: AccountingEntryKindSchema.optional(),
  /** No histórico e no documento. */
  search: searchText(60).optional(),
}).superRefine(oneAccountingScope);
export type AccountingEntryQuery = z.input<typeof AccountingEntryQuerySchema>;
export type AccountingEntryQueryParsed = z.output<typeof AccountingEntryQuerySchema>;

/**
 * Abre um lançamento de várias contas em pares de um débito e um crédito do mesmo valor, na ordem das linhas (o formato que
 * os programas contábeis importam). A soma dos pares é o total do lançamento.
 */
export const pairAccountingLines = <T extends { readonly amount: bigint }>(
  lines: readonly T[],
): { debit: T; credit: T; amount: bigint }[] => {
  const debits = lines.filter((l) => l.amount > 0n).map((line) => ({ line, left: line.amount }));
  const credits = lines.filter((l) => l.amount < 0n).map((line) => ({ line, left: -line.amount }));
  const pairs: { debit: T; credit: T; amount: bigint }[] = [];
  // Primeiro os pares exatos: o histórico fica mais legível.
  for (const d of debits) {
    const c = credits.find((x) => x.left === d.left && x.left > 0n);
    if (!c) continue;
    pairs.push({ debit: d.line, credit: c.line, amount: d.left });
    d.left = 0n;
    c.left = 0n;
  }
  let at = 0;
  for (const d of debits) {
    while (d.left > 0n && at < credits.length) {
      const c = credits[at]!;
      if (c.left === 0n) {
        at += 1;
        continue;
      }
      const amount = d.left < c.left ? d.left : c.left;
      pairs.push({ debit: d.line, credit: c.line, amount });
      d.left -= amount;
      c.left -= amount;
    }
  }
  return pairs;
};

// ---------------------------------------------------------------- balancete

export const AccountingTrialBalanceSchema = z
  .object({
    month: z.string(),
    provisional: z.boolean(),
    /** Contas com saldo ou movimento e os grupos delas. Saldo devedor positivo, credor negativo. */
    rows: z.array(
      AccountingAccountRefSchema.extend({
        section: AccountingSectionSchema,
        postable: z.boolean(),
        level: z.number().int().min(1),
        opening: SignedMoneyValueSchema,
        debit: MoneyValueSchema,
        credit: MoneyValueSchema,
        closing: SignedMoneyValueSchema,
      }),
    ),
    totals: z.object({ debit: MoneyValueSchema, credit: MoneyValueSchema }),
  })
  .meta({ id: 'AccountingTrialBalance' });
export type AccountingTrialBalance = z.infer<typeof AccountingTrialBalanceSchema>;
export const AccountingTrialBalanceQuerySchema = z
  .object({ ...accountingScopeFields, month: AccountingMonthSchema })
  .superRefine(oneAccountingScope);
export type AccountingTrialBalanceQuery = z.infer<typeof AccountingTrialBalanceQuerySchema>;

// ---------------------------------------------------------------- fechamento do mês

export const ACCOUNTING_CLOSING_ISSUES = [
  { key: 'titles_to_review', severity: 'blocking', label: 'Contas a conferir' },
  { key: 'unclassified', severity: 'blocking', label: 'Lançamentos sem conta definida' },
  { key: 'missing_documents', severity: 'blocking', label: 'Despesas sem documento fiscal' },
  { key: 'open_cash_sessions', severity: 'blocking', label: 'Caixas do mês ainda abertos' },
  { key: 'cash_mismatch', severity: 'blocking', label: 'Caixa e bancos diferentes do Financeiro' },
  { key: 'sales_without_note', severity: 'warning', label: 'Vendas sem nota fiscal autorizada' },
  { key: 'doses_without_cost', severity: 'warning', label: 'Saídas de vacina sem custo' },
  { key: 'purchases_to_match', severity: 'warning', label: 'Compras a conciliar com o estoque' },
  { key: 'losses_without_report', severity: 'warning', label: 'Perdas de vacina sem laudo conferido' },
  { key: 'cash_in_transit', severity: 'warning', label: 'Dinheiro em trânsito no fim do mês' },
  { key: 'assets_to_register', severity: 'warning', label: 'Compras de imobilizado sem cadastro do bem' },
  { key: 'assets_over_purchase', severity: 'warning', label: 'Bens cadastrados acima do valor da compra' },
  { key: 'assets_outside_purchases', severity: 'warning', label: 'Imobilizado lançado fora do Contas a pagar' },
  { key: 'tax_assessment_open', severity: 'warning', label: 'Apuração de CBS e IBS ainda não fechada' },
  { key: 'bank_unreconciled', severity: 'warning', label: 'Lançamentos do banco a conciliar' },
  { key: 'bank_statement_missing', severity: 'warning', label: 'Contas bancárias sem o extrato do mês inteiro' },
] as const satisfies readonly { key: string; severity: 'blocking' | 'warning'; label: string }[];
export type AccountingClosingIssueKey = (typeof ACCOUNTING_CLOSING_ISSUES)[number]['key'];
export const AccountingClosingIssueKeySchema = z.enum(
  ACCOUNTING_CLOSING_ISSUES.map((i) => i.key) as [AccountingClosingIssueKey, ...AccountingClosingIssueKey[]],
);
/** Itens mostrados por pendência; a contagem é sempre a total. */
export const ACCOUNTING_CLOSING_ITEMS = 20;

export const AccountingClosingIssueSchema = z.object({
  key: AccountingClosingIssueKeySchema,
  severity: z.enum(['blocking', 'warning']),
  label: z.string(),
  count: z.number().int().min(1),
  amount: MoneyValueSchema.nullable(),
  items: z.array(
    z.object({
      /** O que abrir: título, categoria, venda, recebimento, transferência, a apuração da empresa (raiz do CNPJ), a conta bancária ou nada. */
      target: z.enum([
        'title',
        'sale',
        'receipt',
        'cash_session',
        'disposal',
        'account',
        'assessment',
        'bank_account',
        'none',
      ]),
      id: z.string().nullable(),
      label: z.string(),
      on: IsoDateSchema.nullable(),
      amount: SignedMoneyValueSchema.nullable(),
    }),
  ),
});
export type AccountingClosingIssue = z.infer<typeof AccountingClosingIssueSchema>;

export const AccountingClosingSchema = z
  .object({
    id: UuidSchema,
    month: z.string(),
    closed: PersonStampSchema,
    note: z.string().nullable(),
    entries: z.number().int().min(0),
    /** Os avisos que existiam ao fechar. */
    warnings: z.array(z.object({ key: AccountingClosingIssueKeySchema, count: z.number().int().min(1) })),
    reopened: ReasonStampSchema.nullable(),
    /** Só o último mês fechado se reabre. */
    canReopen: z.boolean(),
  })
  .meta({ id: 'AccountingClosing' });
export type AccountingClosing = z.infer<typeof AccountingClosingSchema>;

export const AccountingDocumentWaiverSchema = z.object({
  id: UuidSchema,
  titleId: UuidSchema,
  label: z.string(),
  amount: MoneyValueSchema,
  waived: ReasonStampSchema,
});
export type AccountingDocumentWaiver = z.infer<typeof AccountingDocumentWaiverSchema>;

/** `GET /accounting/closings` (`accounting.read`): o mês a fechar, com as pendências, e os fechamentos. */
export const AccountingClosingOverviewSchema = z
  .object({
    month: z.string(),
    /** `running`: o mês ainda não terminou; `ready`: pode fechar; `blocked`: há pendência que impede. */
    state: z.enum(['running', 'ready', 'blocked']),
    issues: z.array(AccountingClosingIssueSchema),
    /** Despesas do mês dispensadas do documento, com o motivo. */
    waivers: z.array(AccountingDocumentWaiverSchema),
    closings: z.array(AccountingClosingSchema),
  })
  .meta({ id: 'AccountingClosingOverview' });
export type AccountingClosingOverview = z.infer<typeof AccountingClosingOverviewSchema>;

/** `POST /accounting/closings` (`accounting.close`; `Idempotency-Key`). */
export const AccountingClosingCreateRequestSchema = z
  .object({
    month: AccountingMonthSchema,
    /** Os avisos que a pessoa viu e aceitou: precisam ser os de agora. */
    acknowledged: z.array(AccountingClosingIssueKeySchema).max(20).default([]),
    note: nullableFormField(cleanText(3, 500)).default(null),
  })
  .meta({ id: 'AccountingClosingCreateRequest' });
export type AccountingClosingCreateRequest = z.input<typeof AccountingClosingCreateRequestSchema>;
/** `POST /accounting/closings/:id/reopen` (`accounting.close`; `Idempotency-Key`). */
export const AccountingClosingReopenRequestSchema = z
  .object({ reason: cleanText(3, 300) })
  .meta({ id: 'AccountingClosingReopenRequest' });
export type AccountingClosingReopenRequest = z.input<typeof AccountingClosingReopenRequestSchema>;

/** `POST /accounting/document-waivers` (`accounting.manage`; `Idempotency-Key`): a despesa sem documento, com o motivo. */
export const AccountingDocumentWaiverCreateRequestSchema = z
  .object({ titleId: z.uuid({ error: 'Selecione a conta' }), reason: cleanText(3, 300) })
  .meta({ id: 'AccountingDocumentWaiverCreateRequest' });
export type AccountingDocumentWaiverCreateRequest = z.input<typeof AccountingDocumentWaiverCreateRequestSchema>;

// ---------------------------------------------------------------- perdas de vacina

export const ACCOUNTING_LOSS_SITUATIONS = [
  'no_disposal',
  'missing_documents',
  'to_review',
  'deductible',
  'kept_nondeductible',
  'not_applicable',
] as const;
export const AccountingLossSituationSchema = z.enum(ACCOUNTING_LOSS_SITUATIONS, { error: 'Selecione a situação' });
export type AccountingLossSituation = z.infer<typeof AccountingLossSituationSchema>;
export const ACCOUNTING_LOSS_SITUATION_LABELS: Record<AccountingLossSituation, string> = {
  no_disposal: 'Sem descarte registrado',
  missing_documents: 'Falta documento',
  to_review: 'Pronta para conferir',
  deductible: 'Dedutível',
  kept_nondeductible: 'Mantida indedutível',
  not_applicable: 'Sem descarte possível',
};

export const AccountingLossReviewSchema = z
  .object({
    id: UuidSchema,
    decision: z.enum(['deductible', 'nondeductible']),
    reportNumber: z.string().nullable(),
    reportOn: IsoDateSchema.nullable(),
    authority: z.string().nullable(),
    note: z.string().nullable(),
    reviewed: PersonStampSchema,
  })
  .meta({ id: 'AccountingLossReview' });
export type AccountingLossReview = z.infer<typeof AccountingLossReviewSchema>;

export const AccountingLossSchema = z
  .object({
    movementId: UuidSchema,
    occurredOn: IsoDateSchema,
    unit: z.object({ id: UuidSchema, name: z.string() }),
    vaccineName: z.string(),
    lotNumber: z.string(),
    doses: z.number().int().min(1),
    /** O custo gravado na perda. */
    amount: MoneyValueSchema,
    reason: StockLossReasonSchema,
    situation: AccountingLossSituationSchema,
    disposal: z
      .object({
        id: UuidSchema,
        disposedOn: IsoDateSchema,
        destination: StockDisposalDestinationSchema,
        companyName: z.string().nullable(),
        manifestNumber: z.string().nullable(),
        doses: z.number().int().min(1),
        attachments: z.array(StockAttachmentSchema),
        review: AccountingLossReviewSchema.nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'AccountingLoss' });
export type AccountingLoss = z.infer<typeof AccountingLossSchema>;

/** `GET /accounting/losses` (`accounting.read`; cursor): da mais nova para a mais antiga. Sem mês: desde o início. */
export const AccountingLossQuerySchema = CursorQuerySchema.extend({
  ...accountingScopeFields,
  month: AccountingMonthSchema.optional(),
  /** `pending`: o que ainda pode virar dedutível. */
  pending: z.enum(['true', 'false']).optional(),
}).superRefine(oneAccountingScope);
export type AccountingLossQuery = z.input<typeof AccountingLossQuerySchema>;
export type AccountingLossQueryParsed = z.output<typeof AccountingLossQuerySchema>;
export const AccountingLossPageSchema = pageOf(AccountingLossSchema)
  .extend({ summary: z.object({ deductible: MoneyValueSchema, nondeductible: MoneyValueSchema }) })
  .meta({ id: 'AccountingLossPage' });
export type AccountingLossPage = z.infer<typeof AccountingLossPageSchema>;

/**
 * `POST /accounting/losses/disposals/:id/review` (`accounting.manage`; `Idempotency-Key`): a conferência dos documentos do
 * descarte. Dedutível exige o laudo da autoridade sanitária e a prova da inutilização anexados, e os dados do laudo.
 */
export const AccountingLossReviewRequestSchema = z
  .object({
    decision: z.enum(['deductible', 'nondeductible'], { error: 'Selecione a decisão' }),
    reportNumber: nullableFormField(cleanText(1, 60)).default(null),
    reportOn: IsoDateSchema.nullable().default(null),
    authority: nullableFormField(cleanText(2, 120)).default(null),
    note: nullableFormField(cleanText(3, 500)).default(null),
  })
  .superRefine((v, ctx) => {
    if (v.decision === 'deductible') {
      if (!v.reportNumber)
        ctx.addIssue({ code: 'custom', path: ['reportNumber'], message: 'Informe o número do laudo' });
      if (!v.reportOn) ctx.addIssue({ code: 'custom', path: ['reportOn'], message: 'Informe a data do laudo' });
      if (!v.authority) ctx.addIssue({ code: 'custom', path: ['authority'], message: 'Informe quem emitiu o laudo' });
    } else if (!v.note) {
      ctx.addIssue({ code: 'custom', path: ['note'], message: 'Informe o motivo' });
    }
  })
  .meta({ id: 'AccountingLossReviewRequest' });
export type AccountingLossReviewRequest = z.input<typeof AccountingLossReviewRequestSchema>;

// ---------------------------------------------------------------- exportação do diário

/** Teto de linhas num arquivo (montado na memória). */
export const ACCOUNTING_EXPORT_MAX_ROWS = 100_000;
/**
 * `GET /accounting/journal-export` (`fiscal.export`, rede, MFA; CSRF na leitura) → CSV (`;`, UTF-8) ou Excel, com as colunas
 * de `ACCOUNTING_EXPORT_COLUMNS`. Divide o limite por hora com a exportação contábil.
 */
export const AccountingJournalExportQuerySchema = z
  .object({
    ...accountingScopeFields,
    month: AccountingMonthSchema,
    format: z.enum(['csv', 'xlsx'], { error: 'Selecione o formato' }),
  })
  .superRefine(oneAccountingScope);
export type AccountingJournalExportQuery = z.infer<typeof AccountingJournalExportQuerySchema>;
export const ACCOUNTING_EXPORT_COLUMNS = [
  'Data',
  'Conta Débito',
  'Conta Crédito',
  'Valor',
  'Histórico',
  'CNPJ',
  'Centro de Custo',
  'Chave/Número da NF',
] as const;
/** Nome do arquivo, sem dado pessoal (o CNPJ ou a raiz é da empresa). */
export const accountingExportFileName = (
  owner: string,
  month: string,
  format: 'csv' | 'xlsx',
  provisional: boolean,
): string => `diario-contabil_${owner}_${month}${provisional ? '_provisorio' : ''}.${format}`;

/** Soma de valores em texto, em centavos. */
export const sumAccountingMoney = (values: readonly string[]): string =>
  centsToMoney(values.reduce((acc, v) => acc + moneyToCents(v), 0n));
