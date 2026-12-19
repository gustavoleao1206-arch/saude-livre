import { z } from 'zod';
import { CnpjValueSchema } from './br.js';
import { CursorQuerySchema, pageOf, UuidSchema } from './common.js';
import { SignedMoneyValueSchema } from './finance.js';
import { FISCAL_EXPORT_MONTH_PATTERN } from './fiscal-export.js';
import { MoneyValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';

/*
 * (0.74.0, ADR-0055) Adiantamento de clientes: o que foi pago e ainda não virou dose aplicada, venda a venda. Ver:
 * `finance.read` na unidade da venda. Nenhuma leitura traz pessoa: só a venda, a unidade e os valores.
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
