import { z } from 'zod';
import { CnpjValueSchema } from './br.js';
import { CursorQuerySchema, pageOf, UuidSchema } from './common.js';
import { AdvanceMonthSchema } from './customer-advances.js';
import { SignedMoneyValueSchema } from './finance.js';
import { MoneyValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';

/*
 * (0.74.0, ADR-0055 §3) CBS e IBS do pagamento antecipado: o que o cliente paga antes da dose antecipa o imposto, e a dose
 * aplicada acerta pela alíquota do dia dela. A conta é feita na leitura; o valor do mês só será congelado na apuração. Ver:
 * `fiscal.read` numa unidade do CNPJ.
 */

/** A base legal, para a tela. */
export const FISCAL_ADVANCE_TAX_LEGAL_BASIS =
  'LC 214/2025, art. 10, com a LC 227/2026; Decreto 12.955/2026, art. 11, com o Decreto 13.194/2026';
/** Em 2026 a CBS e o IBS são destacados, e o recolhimento é dispensado a quem cumpre as obrigações do ano de teste. */
export const isFiscalTestYear = (month: string): boolean => month.startsWith('2026-');

export interface AdvanceTax {
  readonly cbsCents: bigint;
  readonly ibsCents: bigint;
}
/** Os fatos de uma venda num dia. */
export interface AdvanceTaxDay {
  /** `AAAA-MM-DD`. */
  readonly on: string;
  /** Recebido menos devolvido. */
  readonly netReceivedCents: bigint;
  /** A receita do dia; o estorno vem negativo, com o dia em que a receita nasceu em `taxOn`. */
  readonly revenue: readonly { readonly taxOn: string; readonly cents: bigint }[];
}
export interface AdvanceTaxMovement {
  readonly on: string;
  /** Doses aplicadas e serviços do dia, com o imposto definitivo. */
  readonly suppliedCents: bigint;
  readonly supplied: AdvanceTax;
  /** Quanto o adiantamento cresceu, com o imposto antecipado. */
  readonly advancedCents: bigint;
  readonly advanced: AdvanceTax;
  /** O adiantamento usado pelas doses e a antecipação abatida do imposto delas. */
  readonly offsetCents: bigint;
  readonly offset: AdvanceTax;
  /** O que foi antecipado além do imposto devido pela dose (a alíquota caiu): segue as regras de pagamento a maior. */
  readonly overpaid: AdvanceTax;
  /** O adiantamento devolvido ao cliente e a antecipação cancelada. */
  readonly cancelledCents: bigint;
  readonly cancelled: AdvanceTax;
  /** Valor do dia sem regra de imposto cadastrada: fica fora da conta. */
  readonly withoutRuleCents: bigint;
}
export interface AdvanceTaxPosition extends AdvanceTax {
  readonly advanceCents: bigint;
}

const ZERO: AdvanceTax = { cbsCents: 0n, ibsCents: 0n };
export const addAdvanceTax = (a: AdvanceTax, b: AdvanceTax): AdvanceTax => ({
  cbsCents: a.cbsCents + b.cbsCents,
  ibsCents: a.ibsCents + b.ibsCents,
});
const minus = (a: AdvanceTax): AdvanceTax => ({ cbsCents: -a.cbsCents, ibsCents: -a.ibsCents });
const positive = (v: bigint): bigint => (v > 0n ? v : 0n);
const smaller = (a: bigint, b: bigint): bigint => (a < b ? a : b);
/** A parte de `total` que cabe a `part` de `whole`, meio para cima. */
const share = (total: bigint, part: bigint, whole: bigint): bigint =>
  whole <= 0n ? 0n : part >= whole ? total : (total * part * 2n + whole) / (whole * 2n);
/** O arredondamento de cada fatia pode diferir em um centavo: não é antecipação a maior. */
const ROUNDING_CENTS = 1n;

/**
 * A antecipação de uma venda, dia a dia. O dia vale pelo saldo: dose aplicada e paga no mesmo dia não antecipa nada.
 * - o adiantamento cresceu: antecipa sobre o crescimento, pela alíquota do dia;
 * - diminuiu: a parte devolvida cancela a antecipação, e a usada por dose abate do imposto dela, na proporção do saldo.
 * `taxOf` devolve nulo quando não há regra no dia.
 */
export function advanceTaxMovements(
  days: readonly AdvanceTaxDay[],
  taxOf: (cents: bigint, on: string) => AdvanceTax | null,
): { movements: AdvanceTaxMovement[]; position: AdvanceTaxPosition } {
  let net = 0n;
  let pool: AdvanceTax = ZERO;
  const movements = [...days]
    .sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0))
    .map((day): AdvanceTaxMovement => {
      let withoutRuleCents = 0n;
      const tax = (cents: bigint, on: string): AdvanceTax => {
        if (cents === 0n) return ZERO;
        const value = taxOf(cents < 0n ? -cents : cents, on);
        if (!value) withoutRuleCents += cents < 0n ? -cents : cents;
        return !value ? ZERO : cents < 0n ? minus(value) : value;
      };
      const suppliedCents = day.revenue.reduce((sum, r) => sum + r.cents, 0n);
      const supplied = day.revenue.reduce<AdvanceTax>((sum, r) => addAdvanceTax(sum, tax(r.cents, r.taxOn)), ZERO);

      const before = positive(net);
      net += day.netReceivedCents - suppliedCents;
      const after = positive(net);
      const advancedCents = positive(after - before);
      const advanced = tax(advancedCents, day.on);
      const released = positive(before - after);
      const cancelledCents = smaller(released, positive(-day.netReceivedCents));
      const offsetCents = released - cancelledCents;
      const cancelled: AdvanceTax = {
        cbsCents: share(pool.cbsCents, cancelledCents, before),
        ibsCents: share(pool.ibsCents, cancelledCents, before),
      };
      const rest = addAdvanceTax(pool, minus(cancelled));
      const used: AdvanceTax = {
        cbsCents: share(rest.cbsCents, offsetCents, before - cancelledCents),
        ibsCents: share(rest.ibsCents, offsetCents, before - cancelledCents),
      };
      const due = offsetCents === 0n ? ZERO : (taxOf(offsetCents, day.on) ?? used);
      const excess = (paid: bigint, owed: bigint) => (paid - owed > ROUNDING_CENTS ? paid - owed : 0n);
      const overpaid: AdvanceTax = {
        cbsCents: excess(used.cbsCents, due.cbsCents),
        ibsCents: excess(used.ibsCents, due.ibsCents),
      };
      pool = addAdvanceTax(addAdvanceTax(rest, minus(used)), advanced);
      return {
        on: day.on,
        suppliedCents,
        supplied,
        advancedCents,
        advanced,
        offsetCents,
        offset: addAdvanceTax(used, minus(overpaid)),
        overpaid,
        cancelledCents,
        cancelled,
        withoutRuleCents,
      };
    });
  return { movements, position: { advanceCents: positive(net), ...pool } };
}

/** O débito do mês: o imposto das doses, mais o antecipado, menos o abatido e o cancelado. O a maior fica de fora. */
export const advanceTaxDebit = (
  m: Pick<AdvanceTaxMovement, 'supplied' | 'advanced' | 'offset' | 'cancelled'>,
): AdvanceTax => addAdvanceTax(addAdvanceTax(m.supplied, m.advanced), minus(addAdvanceTax(m.offset, m.cancelled)));

const TaxSchema = z.object({ cbs: SignedMoneyValueSchema, ibs: SignedMoneyValueSchema });
const TaxedSchema = TaxSchema.extend({ base: SignedMoneyValueSchema });
const taxes = {
  /** Pago antes da dose. */
  advanced: TaxedSchema,
  /** Doses aplicadas e serviços, pelo imposto definitivo. */
  supplied: TaxedSchema,
  /** A antecipação abatida do imposto das doses. */
  offset: TaxedSchema,
  /** A antecipação do que foi devolvido. */
  cancelled: TaxedSchema,
  overpaid: TaxSchema,
  /** Doses + antecipado − abatido − cancelado. */
  debit: TaxSchema,
  /** A antecipação ainda em aberto no fim do mês, com o adiantamento dela. */
  balance: z.object({ base: MoneyValueSchema, cbs: MoneyValueSchema, ibs: MoneyValueSchema }),
  /** Valor sem regra de imposto cadastrada no dia: fora da conta. */
  withoutRule: MoneyValueSchema,
};
export const FiscalAdvanceTaxesSchema = z.object(taxes);
export type FiscalAdvanceTaxes = z.infer<typeof FiscalAdvanceTaxesSchema>;

/** `GET /fiscal/advance-taxes` (`fiscal.read`): o mês de cada CNPJ. */
export const FiscalAdvanceTaxQuerySchema = z.object({
  /** Só o CNPJ desta unidade. */
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  month: AdvanceMonthSchema,
});
export type FiscalAdvanceTaxQuery = z.infer<typeof FiscalAdvanceTaxQuerySchema>;
export const FiscalAdvanceTaxSummarySchema = z
  .object({
    month: z.string(),
    until: IsoDateSchema,
    testYear: z.boolean(),
    entities: z.array(
      FiscalAdvanceTaxesSchema.extend({
        legalEntity: z.object({ id: UuidSchema, cnpj: CnpjValueSchema, name: z.string() }),
      }),
    ),
  })
  .meta({ id: 'FiscalAdvanceTaxSummary' });
export type FiscalAdvanceTaxSummary = z.infer<typeof FiscalAdvanceTaxSummarySchema>;

/** `GET /fiscal/advance-taxes/sales` (`fiscal.read`): as vendas com movimento no mês, da mais nova. */
export const FiscalAdvanceTaxSaleQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  month: AdvanceMonthSchema,
});
export type FiscalAdvanceTaxSaleQuery = z.input<typeof FiscalAdvanceTaxSaleQuerySchema>;
export type FiscalAdvanceTaxSaleQueryParsed = z.output<typeof FiscalAdvanceTaxSaleQuerySchema>;
export const FiscalAdvanceTaxSaleSchema = FiscalAdvanceTaxesSchema.extend({
  sale: z.object({ id: UuidSchema, number: z.number().int() }),
  unit: z.object({ id: UuidSchema, name: z.string() }),
}).meta({ id: 'FiscalAdvanceTaxSale' });
export type FiscalAdvanceTaxSale = z.infer<typeof FiscalAdvanceTaxSaleSchema>;
export const FiscalAdvanceTaxSalePageSchema = pageOf(FiscalAdvanceTaxSaleSchema).meta({
  id: 'FiscalAdvanceTaxSalePage',
});
export type FiscalAdvanceTaxSalePage = z.infer<typeof FiscalAdvanceTaxSalePageSchema>;
