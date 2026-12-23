import { z } from 'zod';
import { CnpjValueSchema } from './br.js';
import { CursorQuerySchema, pageOf, UuidSchema } from './common.js';
import { FinanceTitleSchema } from './finance-titles.js';
import { SignedMoneyValueSchema } from './finance.js';
import { FISCAL_EXPORT_MONTH_PATTERN } from './fiscal-export.js';
import { MoneySchema, MoneyValueSchema, moneyToCents } from './money.js';
import { IsoDateSchema } from './patients.js';

/*
 * (0.74.0, ADR-0055) Adiantamento de clientes: o que foi pago e ainda não virou dose aplicada, venda a venda. Ver:
 * `finance.read` na unidade da venda. O movimento do mês e a lista por venda não trazem pessoa: só a venda, a unidade e os valores.
 * (0.86.0, ADR-0064) A lista por cliente traz o nome só a quem também lê as vendas da unidade; para os demais, o número da venda.
 */

/** O primeiro mês da consulta: o CRM não tem venda de antes. */
export const ADVANCE_EARLIEST_MONTH = '2026-01';
export const AdvanceMonthSchema = z
  .string({ error: 'Informe o mês' })
  .trim()
  .regex(FISCAL_EXPORT_MONTH_PATTERN, 'Use o mês no formato AAAA-MM')
  .refine((month) => month >= ADVANCE_EARLIEST_MONTH, 'A consulta começa em janeiro de 2026');

/**
 * O movimento do mês. Fecha sempre:
 * `opening + received − returned − recognized + receivableChange = closing`.
 */
const movement = {
  opening: MoneyValueSchema,
  /** Pagamentos do mês, já sem os corrigidos. */
  received: SignedMoneyValueSchema,
  /** Devolvido ou a devolver (a devolução conta desde que nasce). */
  returned: SignedMoneyValueSchema,
  /** A receita das doses aplicadas e dos serviços do mês, já sem os estornos. */
  recognized: SignedMoneyValueSchema,
  /** Quanto mudou o que falta receber de doses já aplicadas. */
  receivableChange: SignedMoneyValueSchema,
  closing: MoneyValueSchema,
  /** No fim do mês: doses aplicadas e serviços que o cliente ainda não pagou. */
  receivable: MoneyValueSchema,
};
export const CustomerAdvanceMovementSchema = z.object(movement);
export type CustomerAdvanceMovement = z.infer<typeof CustomerAdvanceMovementSchema>;

/** `GET /finance/customer-advances` (`finance.read`): o movimento do mês, por unidade. */
export const CustomerAdvanceQuerySchema = z.object({
  /** Sem unidade: todas em que a pessoa lê o Financeiro. */
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  month: AdvanceMonthSchema,
});
export type CustomerAdvanceQuery = z.infer<typeof CustomerAdvanceQuerySchema>;
export const CustomerAdvanceSummarySchema = z
  .object({
    month: z.string(),
    /** O dia do saldo final: o último do mês ou, no mês corrente, hoje. */
    until: IsoDateSchema,
    total: CustomerAdvanceMovementSchema,
    units: z.array(
      CustomerAdvanceMovementSchema.extend({
        unit: z.object({ id: UuidSchema, name: z.string() }),
        legalEntity: z.object({ id: UuidSchema, cnpj: CnpjValueSchema, name: z.string() }),
      }),
    ),
    /** Vendas com adiantamento e dose de pacote vencida sem uso: alguém precisa decidir o destino. */
    expired: z.object({ sales: z.number().int().min(0), amount: MoneyValueSchema }),
  })
  .meta({ id: 'CustomerAdvanceSummary' });
export type CustomerAdvanceSummary = z.infer<typeof CustomerAdvanceSummarySchema>;

/** `advance`: com saldo adiantado. `expired`: destas, as com dose vencida sem uso. `receivable`: falta receber. */
export const CUSTOMER_ADVANCE_SITUATIONS = ['advance', 'expired', 'receivable'] as const;
export const CustomerAdvanceSituationSchema = z.enum(CUSTOMER_ADVANCE_SITUATIONS, { error: 'Selecione a situação' });
export type CustomerAdvanceSituation = z.infer<typeof CustomerAdvanceSituationSchema>;
export const CUSTOMER_ADVANCE_SITUATION_LABELS: Record<CustomerAdvanceSituation, string> = {
  advance: 'Com adiantamento',
  expired: 'Pacote vencido com dose sem uso',
  receivable: 'A receber de doses aplicadas',
};

export const CustomerAdvanceSaleSchema = z
  .object({
    sale: z.object({ id: UuidSchema, number: z.number().int() }),
    unit: z.object({ id: UuidSchema, name: z.string() }),
    customerKind: z.enum(['person', 'company']),
    confirmedOn: IsoDateSchema,
    received: MoneyValueSchema,
    returned: MoneyValueSchema,
    recognized: MoneyValueSchema,
    /** O saldo adiantado ou, em `receivable`, o que falta receber. */
    balance: MoneyValueSchema,
    /** Doses ainda não aplicadas hoje. */
    openDoses: z.number().int().min(0),
    /** O primeiro vencimento entre elas, quando a venda tem pacote com validade. */
    usableUntil: IsoDateSchema.nullable(),
    expired: z.boolean(),
  })
  .meta({ id: 'CustomerAdvanceSale' });
export type CustomerAdvanceSale = z.infer<typeof CustomerAdvanceSaleSchema>;

/** `GET /finance/customer-advances/sales` (`finance.read`), da venda mais antiga para a mais nova. */
export const CustomerAdvanceSaleQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  month: AdvanceMonthSchema,
  situation: CustomerAdvanceSituationSchema.default('advance'),
});
export type CustomerAdvanceSaleQuery = z.input<typeof CustomerAdvanceSaleQuerySchema>;
export type CustomerAdvanceSaleQueryParsed = z.output<typeof CustomerAdvanceSaleQuerySchema>;
export const CustomerAdvanceSalePageSchema = pageOf(CustomerAdvanceSaleSchema).meta({ id: 'CustomerAdvanceSalePage' });
export type CustomerAdvanceSalePage = z.infer<typeof CustomerAdvanceSalePageSchema>;

// ---------------------------------------------------------------- por cliente (0.86.0, ADR-0064)

export const CustomerAdvanceCustomerRefSchema = z.object({
  kind: z.enum(['person', 'company']),
  id: UuidSchema,
  /** A empresa, sempre. A pessoa, só a quem tem `sales.read` na unidade da venda: sem o nome, a tela mostra "Cliente da venda nº N". */
  name: z.string().nullable(),
});
export type CustomerAdvanceCustomerRef = z.infer<typeof CustomerAdvanceCustomerRefSchema>;

export const CustomerAdvanceCustomerSchema = z
  .object({
    customer: CustomerAdvanceCustomerRefSchema,
    /** A venda mais antiga que entra no saldo e quantas são. */
    sale: z.object({ id: UuidSchema, number: z.number().int() }),
    sales: z.number().int().min(1),
    units: z.array(z.object({ id: UuidSchema, name: z.string() })),
    received: MoneyValueSchema,
    returned: MoneyValueSchema,
    recognized: MoneyValueSchema,
    /** O adiantamento disponível ou, em `receivable`, o que falta receber. */
    balance: MoneyValueSchema,
    openDoses: z.number().int().min(0),
    usableUntil: IsoDateSchema.nullable(),
    expired: z.boolean(),
  })
  .meta({ id: 'CustomerAdvanceCustomer' });
export type CustomerAdvanceCustomer = z.infer<typeof CustomerAdvanceCustomerSchema>;

/**
 * `POST /finance/customer-advances/customers/search` (`finance.read`): o saldo de hoje de cada cliente, do maior para o menor. O
 * texto vai no corpo porque é nome de pessoa; quem não lê vendas só procura pelo número da venda.
 */
export const CustomerAdvanceCustomerSearchSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }).nullable().default(null),
    situation: CustomerAdvanceSituationSchema.default('advance'),
    search: z.string().trim().max(120, 'Use até 120 caracteres').default(''),
    cursor: CursorQuerySchema.shape.cursor,
    limit: CursorQuerySchema.shape.limit,
  })
  .meta({ id: 'CustomerAdvanceCustomerSearch' });
export type CustomerAdvanceCustomerSearch = z.input<typeof CustomerAdvanceCustomerSearchSchema>;
export type CustomerAdvanceCustomerSearchParsed = z.output<typeof CustomerAdvanceCustomerSearchSchema>;
export const CustomerAdvanceCustomerPageSchema = pageOf(CustomerAdvanceCustomerSchema).meta({
  id: 'CustomerAdvanceCustomerPage',
});
export type CustomerAdvanceCustomerPage = z.infer<typeof CustomerAdvanceCustomerPageSchema>;

export const CUSTOMER_ADVANCE_EVENTS = [
  'payment',
  'payment_undone',
  'refund',
  'refund_undone',
  'use',
  'use_undone',
] as const;
export const CustomerAdvanceEventSchema = z.enum(CUSTOMER_ADVANCE_EVENTS);
export type CustomerAdvanceEvent = z.infer<typeof CustomerAdvanceEventSchema>;
export const CUSTOMER_ADVANCE_EVENT_LABELS: Record<CustomerAdvanceEvent, string> = {
  payment: 'Pagamento recebido',
  payment_undone: 'Pagamento corrigido',
  refund: 'Devolução ao cliente',
  refund_undone: 'Devolução desfeita',
  use: 'Dose aplicada ou serviço feito',
  use_undone: 'Uso estornado',
};

/**
 * `GET /finance/customer-advances/customers/:kind/:id?unitId=` (`finance.read`): o extrato do cliente. O crédito só nasce do que
 * entrou no caixa ou no banco, e cada uso o diminui sem nova entrada de dinheiro.
 */
export const CustomerAdvanceStatementQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
});
export type CustomerAdvanceStatementQuery = z.input<typeof CustomerAdvanceStatementQuerySchema>;
export const CustomerAdvanceStatementSchema = z
  .object({
    customer: CustomerAdvanceCustomerRefSchema,
    received: MoneyValueSchema,
    returned: MoneyValueSchema,
    recognized: MoneyValueSchema,
    /** O crédito disponível e, à parte, o que falta receber: a sobra de uma venda não paga outra. */
    available: MoneyValueSchema,
    receivable: MoneyValueSchema,
    /** Recebido − devolvido − usado = `available` − `receivable`. */
    balance: SignedMoneyValueSchema,
    /** Do mais antigo ao mais novo, com o saldo depois de cada um. */
    entries: z.array(
      z.object({
        id: z.string(),
        event: CustomerAdvanceEventSchema,
        occurredOn: IsoDateSchema,
        sale: z.object({ id: UuidSchema, number: z.number().int() }),
        unit: z.object({ id: UuidSchema, name: z.string() }),
        /** O efeito no saldo, com sinal. */
        amount: SignedMoneyValueSchema,
        balanceAfter: SignedMoneyValueSchema,
      }),
    ),
    /** O que ainda vai usar o crédito: uma linha para cada dose a aplicar, na ordem da venda, com o saldo da venda antes e depois. */
    upcoming: z.array(
      z.object({
        sale: z.object({ id: UuidSchema, number: z.number().int() }),
        amount: MoneyValueSchema,
        balanceBefore: SignedMoneyValueSchema,
        balanceAfter: SignedMoneyValueSchema,
      }),
    ),
  })
  .meta({ id: 'CustomerAdvanceStatement' });
export type CustomerAdvanceStatement = z.infer<typeof CustomerAdvanceStatementSchema>;

/**
 * `POST /finance/customer-advances/offsets` (`finance.write`; `Idempotency-Key`): o crédito de uma empresa (`sale_credit`) abate uma
 * fatura dela (`sale_invoice`) do mesmo CNPJ. São duas baixas ligadas, sem dinheiro: nada entra no caixa nem no banco, e o estorno
 * de uma desfaz a outra. Nunca passa do que sobra no crédito nem do que falta na fatura.
 */
export const CustomerCreditOffsetRequestSchema = z
  .object({
    creditTitleId: z.uuid({ error: 'Selecione o crédito' }),
    invoiceTitleId: z.uuid({ error: 'Selecione a fatura' }),
    amount: MoneySchema.refine((v) => moneyToCents(v) > 0n, 'O valor precisa ser maior que zero'),
  })
  .meta({ id: 'CustomerCreditOffsetRequest' });
export type CustomerCreditOffsetRequest = z.input<typeof CustomerCreditOffsetRequestSchema>;
export const CustomerCreditOffsetSchema = z
  .object({
    /** A baixa do lado da fatura: `GET /finance/settlement-batches/:id` mostra os dois. */
    batchId: UuidSchema,
    credit: FinanceTitleSchema,
    invoice: FinanceTitleSchema,
    amount: MoneyValueSchema,
  })
  .meta({ id: 'CustomerCreditOffset' });
export type CustomerCreditOffset = z.infer<typeof CustomerCreditOffsetSchema>;
