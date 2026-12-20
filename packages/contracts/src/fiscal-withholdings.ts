import { z } from 'zod';
import { CnpjValueSchema } from './br.js';
import { UuidSchema } from './common.js';
import { FISCAL_EXPORT_MONTH_PATTERN } from './fiscal-export.js';
import { MoneyValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';
import { type WithholdingTax, WithholdingSchema, WithholdingTaxSchema } from './withholdings.js';

/*
 * (0.76.0, ADR-0057 §6) Retenções do mês, pela data do pagamento: o que os clientes retiveram da CCA (a compensar) e o que a
 * CCA reteve dos fornecedores (a recolher, e base da EFD-Reinf). O CRM prepara, o contador transmite.
 */

/** O evento da EFD-Reinf de cada tributo que a CCA retém. O ISS é do município e fica de fora. */
export const REINF_EVENTS: Record<WithholdingTax, 'R-4020' | 'R-2010' | null> = {
  irrf: 'R-4020',
  csll: 'R-4020',
  pis: 'R-4020',
  cofins: 'R-4020',
  inss: 'R-2010',
  iss: null,
};

/** Linhas de cada lista na tela; os totais e a exportação contam tudo. */
export const WITHHOLDING_ROWS_LIMIT = 500;

export const FiscalWithholdingRowSchema = z
  .object({
    settlementId: UuidSchema,
    titleId: UuidSchema,
    settledOn: IsoDateSchema,
    issuedOn: IsoDateSchema,
    unit: z.object({ id: UuidSchema, name: z.string() }),
    legalEntity: z.object({ id: UuidSchema, cnpj: CnpjValueSchema, name: z.string() }),
    /** Quem reteve ou de quem foi retido. Sem CNPJ quando não está no cadastro. */
    party: z.object({ name: z.string(), cnpj: CnpjValueSchema.nullable() }),
    documentNumber: z.string().nullable(),
    description: z.string(),
    /** O principal da baixa. */
    gross: MoneyValueSchema,
    withheld: MoneyValueSchema,
    items: z.array(WithholdingSchema),
    /** A baixa antiga, com um valor só. */
    unspecified: MoneyValueSchema,
  })
  .meta({ id: 'FiscalWithholdingRow' });
export type FiscalWithholdingRow = z.infer<typeof FiscalWithholdingRowSchema>;

const sideFields = {
  total: MoneyValueSchema,
  totals: z.array(WithholdingSchema),
  unspecified: MoneyValueSchema,
  rows: z.array(FiscalWithholdingRowSchema),
  count: z.number().int().min(0),
};

/** `GET /fiscal/withholdings` (`fiscal.read`, nas unidades da pessoa). */
export const FiscalWithholdingQuerySchema = z.object({
  month: z.string().regex(FISCAL_EXPORT_MONTH_PATTERN, 'Use o mês no formato AAAA-MM'),
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
});
export type FiscalWithholdingQuery = z.infer<typeof FiscalWithholdingQuerySchema>;
export const FiscalWithholdingReportSchema = z
  .object({
    month: z.string(),
    /** Retido pelos clientes: abate o que a empresa deve dos mesmos tributos. */
    suffered: z.object(sideFields),
    /** Retido dos fornecedores: precisa ser recolhido e informado na EFD-Reinf. */
    made: z.object({
      ...sideFields,
      /** O vencimento de cada grupo; nulo no ISS, que é do município. */
      due: z.array(
        z.object({ taxes: z.array(WithholdingTaxSchema), amount: MoneyValueSchema, dueOn: IsoDateSchema.nullable() }),
      ),
    }),
  })
  .meta({ id: 'FiscalWithholdingReport' });
export type FiscalWithholdingReport = z.infer<typeof FiscalWithholdingReportSchema>;

export const WITHHOLDING_SIDES = ['suffered', 'made'] as const;
export const WITHHOLDING_SIDE_LABELS: Record<(typeof WITHHOLDING_SIDES)[number], string> = {
  suffered: 'Retido por clientes',
  made: 'Retido de fornecedores',
};
/** `GET /fiscal/withholdings/export` (`fiscal.export`, de rede; CSRF na leitura): CSV ou Excel do mês. */
export const FiscalWithholdingExportQuerySchema = FiscalWithholdingQuerySchema.extend({
  side: z.enum(WITHHOLDING_SIDES, { error: 'Selecione a lista' }),
  format: z.enum(['csv', 'xlsx'], { error: 'Selecione o formato' }),
});
export type FiscalWithholdingExportQuery = z.infer<typeof FiscalWithholdingExportQuerySchema>;
/** Nome do arquivo, sem dado pessoal. */
export const withholdingExportFileName = (
  side: (typeof WITHHOLDING_SIDES)[number],
  month: string,
  format: 'csv' | 'xlsx',
): string => `retencoes-${side === 'made' ? 'de-fornecedores' : 'de-clientes'}_${month}.${format}`;
