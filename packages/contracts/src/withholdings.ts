import { z } from 'zod';
import { cleanText, hasNoDuplicates, nullableFormField, PersonStampSchema } from './common.js';
import { PercentSchema, PercentValueSchema } from './finance.js';
import { centsToMoney, MoneySchema, MoneyValueSchema, moneyToCents, percentOfCents } from './money.js';

/*
 * (0.76.0, ADR-0057 §4 e §5) Retenções na fonte, separadas por tributo. A empresa cliente retém do que paga à CCA, e a CCA
 * retém do que paga ao fornecedor. O CRM sugere pelo contrato ou pela nota; a pessoa confirma o que foi retido de verdade.
 */

export const WITHHOLDING_TAXES = ['irrf', 'csll', 'pis', 'cofins', 'iss', 'inss'] as const;
export const WithholdingTaxSchema = z.enum(WITHHOLDING_TAXES, { error: 'Selecione o tributo' });
export type WithholdingTax = z.infer<typeof WithholdingTaxSchema>;
export const WITHHOLDING_TAX_LABELS: Record<WithholdingTax, string> = {
  irrf: 'IRRF',
  csll: 'CSLL',
  pis: 'PIS',
  cofins: 'Cofins',
  iss: 'ISS',
  inss: 'INSS',
};

export const WithholdingSchema = z
  .object({ tax: WithholdingTaxSchema, amount: MoneyValueSchema })
  .meta({ id: 'Withholding' });
export type Withholding = z.infer<typeof WithholdingSchema>;

export const WithholdingInputSchema = z
  .object({
    tax: WithholdingTaxSchema,
    amount: MoneySchema.refine((v) => moneyToCents(v) > 0n, 'O valor retido precisa ser maior que zero'),
  })
  .meta({ id: 'WithholdingInput' });
export const WithholdingsInputSchema = z
  .array(WithholdingInputSchema)
  .max(WITHHOLDING_TAXES.length)
  .refine((list) => hasNoDuplicates(list.map((w) => w.tax)), 'Cada tributo entra uma vez só');

export const withholdingsCents = (list: readonly { readonly amount: string }[]): bigint =>
  list.reduce((sum, w) => sum + moneyToCents(w.amount), 0n);

// ---------------------------------------------------------------- contrato com empresa

/** Quem contrata: a regra de retenção muda com a esfera. */
export const CONTRACT_SPHERES = ['private', 'federal', 'state', 'municipal'] as const;
export const ContractSphereSchema = z.enum(CONTRACT_SPHERES, { error: 'Selecione quem contrata' });
export type ContractSphere = z.infer<typeof ContractSphereSchema>;
export const CONTRACT_SPHERE_LABELS: Record<ContractSphere, string> = {
  private: 'Empresa privada',
  federal: 'Órgão público federal',
  state: 'Órgão público estadual',
  municipal: 'Órgão público municipal',
};

/** O INSS fica de fora: a vacinação não é cessão de mão de obra. Se o cliente retiver, a pessoa informa na baixa. */
export const CONTRACT_WITHHOLDING_TAXES = [
  'irrf',
  'csll',
  'pis',
  'cofins',
  'iss',
] as const satisfies readonly WithholdingTax[];
export type ContractWithholdingTax = (typeof CONTRACT_WITHHOLDING_TAXES)[number];
const ratesOf = <T extends z.ZodType>(rate: T) => ({ irrf: rate, csll: rate, pis: rate, cofins: rate, iss: rate });
export const ContractWithholdingRatesSchema = z.object(ratesOf(PercentValueSchema));
export type ContractWithholdingRates = z.infer<typeof ContractWithholdingRatesSchema>;
export const NO_WITHHOLDING_RATES: ContractWithholdingRates = {
  irrf: '0.00',
  csll: '0.00',
  pis: '0.00',
  cofins: '0.00',
  iss: '0.00',
};

/** A retenção de PIS e Cofins acaba nos pagamentos feitos a partir de 2027 (LC 214/2025, arts. 509 e 542, V e XXI). */
export const WITHHOLDING_PIS_COFINS_UNTIL = '2026-12-31';

export const ContractWithholdingSchema = z
  .object({
    sphere: ContractSphereSchema,
    /** A vacinação acontece na sede do cliente. */
    onSite: z.boolean(),
    rates: ContractWithholdingRatesSchema,
    reason: z.string().nullable(),
    recorded: PersonStampSchema,
  })
  .meta({ id: 'ContractWithholding' });
export type ContractWithholding = z.infer<typeof ContractWithholdingSchema>;

const withRates = (rates: ContractWithholdingRates): boolean =>
  CONTRACT_WITHHOLDING_TAXES.some((tax) => Number(rates[tax]) > 0);

/** `PUT /company-contracts/:id/withholding` (`companies.manage`): em rascunho ou ativo. Ligar a retenção pede o motivo. */
export const ContractWithholdingUpdateRequestSchema = z
  .object({
    sphere: ContractSphereSchema,
    onSite: z.boolean(),
    rates: z.object(ratesOf(PercentSchema)),
    reason: nullableFormField(cleanText(3, 300)).default(null),
  })
  .superRefine((v, ctx) => {
    if (withRates(v.rates) && v.reason === null) {
      ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Informe por que o cliente retém' });
    }
    if (CONTRACT_WITHHOLDING_TAXES.reduce((sum, tax) => sum + Number(v.rates[tax]), 0) >= 100) {
      ctx.addIssue({ code: 'custom', path: ['rates', 'irrf'], message: 'As retenções somam 100% ou mais' });
    }
  })
  .meta({ id: 'ContractWithholdingUpdateRequest' });
export type ContractWithholdingUpdateRequest = z.input<typeof ContractWithholdingUpdateRequestSchema>;

/** O que conferir no contrato: só avisa, não decide. */
export const contractWithholdingNotices = (
  w: Pick<ContractWithholding, 'sphere' | 'onSite' | 'rates'>,
  today: string,
): string[] => {
  const notices: string[] = [];
  if (w.sphere === 'federal' && Number(w.rates.irrf) === 0) {
    notices.push(
      'Órgão federal retém imposto de renda e CSLL do que paga (Lei 9.430/1996, art. 64). Confira os percentuais no contrato.',
    );
  }
  if ((w.sphere === 'state' || w.sphere === 'municipal') && !withRates(w.rates)) {
    notices.push('Estado e município têm regra própria de retenção. Confira com o órgão antes da primeira fatura.');
  }
  if (w.sphere === 'private' && w.onSite) {
    notices.push(
      'A solução da Receita que dispensa a retenção (SC Cosit 224/2026) fala da vacinação na clínica, e não na sede do cliente. Confira com o contador.',
    );
  }
  if (today > WITHHOLDING_PIS_COFINS_UNTIL && (Number(w.rates.pis) > 0 || Number(w.rates.cofins) > 0)) {
    notices.push(
      'A retenção de PIS e Cofins acabou nos pagamentos feitos a partir de 01/01/2027: eles não entram na sugestão.',
    );
  }
  return notices;
};

/** A retenção de um recebimento pelos percentuais do contrato, meio para cima. A pessoa ajusta ao que o cliente fez. */
export const suggestWithholdings = (amount: string, rates: ContractWithholdingRates, on: string): Withholding[] =>
  CONTRACT_WITHHOLDING_TAXES.flatMap((tax) => {
    if ((tax === 'pis' || tax === 'cofins') && on > WITHHOLDING_PIS_COFINS_UNTIL) return [];
    const cents = percentOfCents(moneyToCents(amount), rates[tax]);
    return cents > 0n ? [{ tax, amount: centsToMoney(cents) }] : [];
  });

// ---------------------------------------------------------------- no título

/**
 * O que ainda falta reter no título. `title`: previsto na conta a pagar e aprovado com ela; `contract`: calculado sobre o
 * saldo em aberto pelos percentuais do contrato da empresa.
 */
export const TitleWithholdingsSchema = z
  .object({ source: z.enum(['title', 'contract']), items: z.array(WithholdingSchema) })
  .meta({ id: 'TitleWithholdings' });
export type TitleWithholdings = z.infer<typeof TitleWithholdingsSchema>;
