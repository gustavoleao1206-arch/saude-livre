import { z } from 'zod';
import {
  cleanText,
  CursorQuerySchema,
  nullableFormField,
  pageOf,
  PersonStampSchema,
  ReasonStampSchema,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { FinanceCounterpartySchema, FinanceManualCounterpartySchema } from './finance-titles.js';
import { MoneySchema, MoneyValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';

/*
 * Despesa fixa mensal (0.16.1; decisão 37; `.ai/architecture/M06-revisao-financeiro.md` 4.5).
 * O MODELO (aluguel, energia, internet) é aprovado uma vez por outra pessoa com `finance.approve`, que não o
 * criou nem o alterou por último. Ativo, ele gera o título a pagar de cada mês 30 dias antes do vencimento
 * (job diário e na aprovação), já aprovado até o valor do modelo (`approval_waived`), com a origem `manual` e o
 * id do modelo (`FinanceTitle.recurringPayableId`). Um título por modelo e vencimento.
 * Alterar um modelo ativo o devolve para "a aprovar"; os títulos já gerados não mudam. "Excluir" é encerrar
 * (não gera mais); os títulos gerados se cancelam um a um.
 * Ler: `finance.read` nas unidades; criar, alterar, enviar, encerrar e cancelar: `finance.write`; aprovar e
 * recusar: `finance.approve` (rede).
 */

/** (0.86.0, ADR-0064) `paused`: não gera títulos até alguém retomar; os meses parados não são gerados depois. */
export const FINANCE_RECURRING_STATUSES = [
  'draft',
  'pending_approval',
  'active',
  'paused',
  'ended',
  'cancelled',
] as const;
export const FinanceRecurringStatusSchema = z.enum(FINANCE_RECURRING_STATUSES, { error: 'Selecione a situação' });
export type FinanceRecurringStatus = z.infer<typeof FinanceRecurringStatusSchema>;
export const FINANCE_RECURRING_STATUS_LABELS: Record<FinanceRecurringStatus, string> = {
  draft: 'Rascunho',
  pending_approval: 'A aprovar',
  active: 'Ativa',
  paused: 'Pausada',
  ended: 'Encerrada',
  cancelled: 'Cancelada',
};

/** Dias antes do vencimento em que o título do mês é gerado. */
export const FINANCE_RECURRING_LEAD_DAYS = 30;

export const FinanceRecurringPayableSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    counterparty: FinanceCounterpartySchema,
    category: z.object({ id: UuidSchema, name: z.string() }),
    description: z.string(),
    documentNumber: z.string().nullable(),
    amount: MoneyValueSchema,
    /** Primeiro vencimento; os seguintes caem no mesmo dia de cada mês (ou no último dia do mês). */
    firstDueOn: IsoDateSchema,
    /** Último vencimento (opcional): depois dele, nada mais é gerado. */
    lastDueOn: IsoDateSchema.nullable(),
    expectedAccount: z.object({ id: UuidSchema, name: z.string() }).nullable(),
    status: FinanceRecurringStatusSchema,
    /** O próximo vencimento ainda sem título (nulo se o modelo não gera mais). */
    nextDueOn: IsoDateSchema.nullable(),
    /** Quantos títulos o modelo já gerou. */
    generatedCount: z.number().int().min(0),
    created: PersonStampSchema,
    updated: PersonStampSchema.nullable(),
    approved: PersonStampSchema.nullable(),
    rejected: ReasonStampSchema.nullable(),
    ended: ReasonStampSchema.nullable(),
    cancelled: ReasonStampSchema.nullable(),
    /** (0.86.0) A última pausa e a última retomada. */
    paused: ReasonStampSchema.nullable(),
    resumed: PersonStampSchema.nullable(),
    version: z.number().int().min(1),
  })
  .meta({ id: 'FinanceRecurringPayable' });
export type FinanceRecurringPayable = z.infer<typeof FinanceRecurringPayableSchema>;

export const FinanceRecurringPayablePageSchema = pageOf(FinanceRecurringPayableSchema).meta({
  id: 'FinanceRecurringPayablePage',
});
export type FinanceRecurringPayablePage = z.infer<typeof FinanceRecurringPayablePageSchema>;

export const FinanceRecurringListQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  status: FinanceRecurringStatusSchema.optional(),
});
export type FinanceRecurringListQuery = z.input<typeof FinanceRecurringListQuerySchema>;

const recurringFields = {
  counterparty: FinanceManualCounterpartySchema,
  categoryId: z.uuid({ error: 'Selecione a categoria' }),
  description: cleanText(3, 200),
  documentNumber: nullableFormField(cleanText(1, 60)).default(null),
  amount: MoneySchema.refine((v) => Number(v) > 0, 'O valor precisa ser maior que zero'),
  firstDueOn: IsoDateSchema,
  lastDueOn: IsoDateSchema.nullable().default(null),
  expectedAccountId: z.uuid({ error: 'Selecione a conta' }).nullable().default(null),
};
const lastAfterFirst = (v: { firstDueOn?: string; lastDueOn?: string | null }) =>
  !v.firstDueOn || !v.lastDueOn || v.lastDueOn >= v.firstDueOn;

/** O modelo nasce em rascunho; vai para a aprovação por `POST …/submit`. */
export const FinanceRecurringCreateRequestSchema = z
  .object({ unitId: z.uuid({ error: 'Selecione a unidade' }), ...recurringFields })
  .refine(lastAfterFirst, { path: ['lastDueOn'], message: 'O último vencimento é igual ou posterior ao primeiro' })
  .meta({ id: 'FinanceRecurringCreateRequest' });
export type FinanceRecurringCreateRequest = z.input<typeof FinanceRecurringCreateRequestSchema>;

/** Alteração (rascunho, a aprovar, ativo ou pausado): o modelo ativo ou pausado volta para "a aprovar". */
export const FinanceRecurringUpdateRequestSchema = z
  .object({
    version: VersionSchema,
    counterparty: FinanceManualCounterpartySchema.optional(),
    categoryId: z.uuid({ error: 'Selecione a categoria' }).optional(),
    description: cleanText(3, 200).optional(),
    documentNumber: nullableFormField(cleanText(1, 60)).optional(),
    amount: MoneySchema.refine((v) => Number(v) > 0, 'O valor precisa ser maior que zero').optional(),
    firstDueOn: IsoDateSchema.optional(),
    lastDueOn: IsoDateSchema.nullable().optional(),
    expectedAccountId: z.uuid({ error: 'Selecione a conta' }).nullable().optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), 'Informe ao menos um campo')
  .meta({ id: 'FinanceRecurringUpdateRequest' });
export type FinanceRecurringUpdateRequest = z.input<typeof FinanceRecurringUpdateRequestSchema>;

/** Recusa, encerramento e cancelamento: com o motivo. */
export const FinanceRecurringReasonRequestSchema = z
  .object({ version: VersionSchema, reason: cleanText(3, 300) })
  .meta({ id: 'FinanceRecurringReasonRequest' });
export type FinanceRecurringReasonRequest = z.input<typeof FinanceRecurringReasonRequestSchema>;

/**
 * (0.86.0) Os próximos vencimentos do modelo a partir de `from`, no mesmo dia de cada mês (ou no último dia do mês): a prévia do
 * que a alteração alcança. A mesma conta da geração na API.
 */
export const recurringDueDates = (
  rule: { firstDueOn: string; lastDueOn: string | null },
  from: string,
  limit: number,
): string[] => {
  const [year, month, day] = rule.firstDueOn.split('-').map(Number) as [number, number, number];
  const out: string[] = [];
  for (let i = 0; out.length < limit && i < 1200; i++) {
    const start = new Date(Date.UTC(year, month - 1 + i, 1));
    const last = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
    start.setUTCDate(Math.min(day, last));
    const due = start.toISOString().slice(0, 10);
    if (rule.lastDueOn && due > rule.lastDueOn) break;
    if (due >= from) out.push(due);
  }
  return out;
};
