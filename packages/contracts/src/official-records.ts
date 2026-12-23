import { z } from 'zod';
import {
  OfficialRecordEnvironmentSchema,
  OfficialRecordResolutionSchema,
  OfficialRecordStatusSchema,
} from './applications.js';
import { booleanQuery, CursorQuerySchema, IsoDateTimeSchema, pageOf, UuidSchema } from './common.js';
import { IsoDateSchema } from './patients.js';

/**
 * Envio ao DataSUS (RNDS), F3 (contratos 0.26.1; `.ai/architecture/M08-datasus.md`): o painel dos envios da fila
 * `rnds_outbox`, por unidade. A Portaria GM/MS 5.663/2024 pede o envio conforme a conectividade da sala: o painel mostra o que passou
 * do prazo e reprocessa os erros em lote. Dado de saúde (o nome da pessoa e a vacina): a leitura é auditada.
 */

/** Prazo da portaria para as salas com internet. */
export const OFFICIAL_RECORD_DEADLINE_HOURS = 24;
export const OFFICIAL_RECORD_OFFLINE_HOURS = 15 * 24;
export const OFFICIAL_RECORD_REVIEW_CODES = [
  'RNDS-CONFERIR',
  'RNDS-SEM-ID',
  'RNDS-REDE',
  'provider_error',
  'RNDS-DUPLICADA',
];
export const officialRecordNeedsReview = (value: { status: string; error?: { code: string } | null }) =>
  ['pending', 'error'].includes(value.status) && OFFICIAL_RECORD_REVIEW_CODES.includes(value.error?.code ?? '');

export const OfficialRecordKindSchema = z.enum(['register', 'replace', 'cancel']).meta({ id: 'OfficialRecordKind' });
export type OfficialRecordKind = z.infer<typeof OfficialRecordKindSchema>;
export const OFFICIAL_RECORD_KIND_LABELS: Record<OfficialRecordKind, string> = {
  register: 'Registro',
  replace: 'Retificação',
  cancel: 'Cancelamento',
};

/** `GET /official-records` (`applications.read` na unidade). */
export const OfficialRecordListQuerySchema = CursorQuerySchema.extend({
  unitId: UuidSchema,
  status: OfficialRecordStatusSchema.optional(),
  kind: OfficialRecordKindSchema.optional(),
  /** Só os que passaram do prazo da sala sem confirmação (aguardando, enviando ou com erro). */
  late: booleanQuery().optional(),
  /** Período pela data da aplicação, no fuso da unidade (AAAA-MM-DD, inclusive). */
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
});
export type OfficialRecordListQuery = z.input<typeof OfficialRecordListQuerySchema>;

export const OfficialRecordItemSchema = z
  .object({
    outboxId: UuidSchema,
    kind: OfficialRecordKindSchema,
    status: OfficialRecordStatusSchema,
    environment: OfficialRecordEnvironmentSchema.nullable(),
    externalId: z.string().nullable(),
    attempts: z.number().int().min(0),
    error: z.object({ code: z.string(), message: z.string() }).nullable(),
    /** (0.88.0, ADR-0066) Ver `OfficialRecordResolutionSchema` e a decisão do estorno. */
    resolution: OfficialRecordResolutionSchema.nullable().optional(),
    awaitingDecision: z.boolean().optional(),
    /** Passou do prazo da sala sem confirmação. */
    late: z.boolean(),
    deadlineAt: IsoDateTimeSchema.optional(),
    dueSoon: z.boolean().optional(),
    nextAttemptAt: IsoDateTimeSchema.nullable().optional(),
    lastAttemptAt: IsoDateTimeSchema.nullable().optional(),
    missing: z.array(z.string()).optional(),
    applicationId: UuidSchema,
    appliedAt: IsoDateTimeSchema,
    patient: z.object({ personId: UuidSchema, name: z.string() }),
    vaccine: z.object({ id: UuidSchema, name: z.string() }),
    vaccinator: z.object({ id: UuidSchema, name: z.string() }),
    confirmedAt: IsoDateTimeSchema.nullable(),
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'OfficialRecordItem' });
export type OfficialRecordItem = z.infer<typeof OfficialRecordItemSchema>;

export const OfficialRecordPageSchema = pageOf(OfficialRecordItemSchema).meta({ id: 'OfficialRecordPage' });
export type OfficialRecordPage = z.infer<typeof OfficialRecordPageSchema>;

/** `GET /official-records/summary?unitId=`: as contagens do painel. */
export const OfficialRecordSummarySchema = z
  .object({
    pending: z.number().int().min(0),
    processing: z.number().int().min(0),
    error: z.number().int().min(0),
    confirmed: z.number().int().min(0),
    skipped: z.number().int().min(0),
    simulated: z.number().int().min(0).optional(),
    homologation: z.number().int().min(0).optional(),
    review: z.number().int().min(0).optional(),
    dueSoon: z.number().int().min(0).optional(),
    provider: z.enum(['disabled', 'simulated', 'fhir']).optional(),
    /** Sem confirmação depois do prazo da sala (aguardando, enviando ou com erro). */
    late: z.number().int().min(0),
    /** A aplicação mais antiga ainda sem confirmação, ou nulo. */
    oldestUnconfirmedAt: IsoDateTimeSchema.nullable(),
  })
  .meta({ id: 'OfficialRecordSummary' });
export type OfficialRecordSummary = z.infer<typeof OfficialRecordSummarySchema>;

/** `POST /official-records/retry` (`applications.write` na unidade): devolve à fila os envios com erro. */
export const OfficialRecordRetryRequestSchema = z
  .object({
    unitId: UuidSchema,
    outboxIds: z.array(UuidSchema).min(1, 'Selecione ao menos um envio').max(100, 'No máximo 100 por vez'),
  })
  .meta({ id: 'OfficialRecordRetryRequest' });
export type OfficialRecordRetryRequest = z.input<typeof OfficialRecordRetryRequestSchema>;

export const OfficialRecordRetryResponseSchema = z
  .object({
    /** Voltaram para a fila. */
    retried: z.number().int().min(0),
    /** Não estavam com erro (já na fila, enviados ou cancelados): ficam como estão. */
    skipped: z.number().int().min(0),
  })
  .meta({ id: 'OfficialRecordRetryResponse' });
export type OfficialRecordRetryResponse = z.infer<typeof OfficialRecordRetryResponseSchema>;
