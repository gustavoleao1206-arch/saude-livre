import { z } from 'zod';
import {
  CursorQuerySchema,
  IsoDateTimeSchema,
  nullableFormField,
  cleanMultilineText,
  cleanText,
  pageOf,
  PersonStampSchema,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { PercentSchema, PercentValueSchema } from './finance.js';
import { MoneyValueSchema } from './money.js';

/*
 * M13 — Fiscal (0.11.0, ADR-0015): NFS-e de serviço (F1) pelo emissor nacional (F2), emitida no pagamento da
 * venda (F4). Configuração por CNPJ; a nota nasce na fila quando a venda fica paga e um emissor por adaptador
 * (simulado fora de produção) a autoriza ou rejeita. Ler: `fiscal.read`; agir: `fiscal.write` (unidade);
 * configurar: `fiscal.settings.manage` (rede).
 */

export const FISCAL_TAX_REGIMES = ['lucro_real', 'lucro_presumido', 'simples_nacional'] as const;
export const FiscalTaxRegimeSchema = z.enum(FISCAL_TAX_REGIMES, { error: 'Selecione o regime tributário' });
export type FiscalTaxRegime = z.infer<typeof FiscalTaxRegimeSchema>;
export const FISCAL_TAX_REGIME_LABELS: Record<FiscalTaxRegime, string> = {
  lucro_real: 'Lucro Real',
  lucro_presumido: 'Lucro Presumido',
  simples_nacional: 'Simples Nacional',
};

export const FISCAL_ENVIRONMENTS = ['simulated', 'homologation', 'production'] as const;
export const FiscalEnvironmentSchema = z.enum(FISCAL_ENVIRONMENTS);
export type FiscalEnvironment = z.infer<typeof FiscalEnvironmentSchema>;
export const FISCAL_ENVIRONMENT_LABELS: Record<FiscalEnvironment, string> = {
  simulated: 'Simulação (sem valor fiscal)',
  homologation: 'Homologação do emissor nacional',
  production: 'Produção',
};

/** Código de tributação nacional do serviço (6 dígitos) e código IBGE do município (7 dígitos). */
const serviceCode = z
  .string({ error: 'Informe o código do serviço' })
  .trim()
  .regex(/^\d{6}$/, 'Use os 6 dígitos do código de tributação nacional');
const municipalityCode = z
  .string({ error: 'Informe o município' })
  .trim()
  .regex(/^\d{7}$/, 'Use os 7 dígitos do código IBGE do município');

/** Configuração fiscal de um CNPJ (`GET /fiscal/settings`). `configured: false` = ainda sem configuração. */
export const FiscalSettingsSchema = z
  .object({
    legalEntityId: UuidSchema,
    cnpj: z.string(),
    corporateName: z.string(),
    configured: z.boolean(),
    /** Emissão automática na venda paga. */
    enabled: z.boolean(),
    enabledAt: IsoDateTimeSchema.nullable(),
    municipalRegistration: z.string().nullable(),
    municipalityCode: z.string().nullable(),
    taxRegime: FiscalTaxRegimeSchema,
    serviceCode: z.string().nullable(),
    serviceDescription: z.string().nullable(),
    issRate: PercentValueSchema,
    cbsRate: PercentValueSchema,
    ibsRate: PercentValueSchema,
    /** O certificado A1 espera a decisão F3: hoje é sempre `false`. */
    certificateConfigured: z.boolean(),
    version: z.number().int().min(0),
    updated: PersonStampSchema.nullable(),
  })
  .meta({ id: 'FiscalSettings' });
export type FiscalSettings = z.infer<typeof FiscalSettingsSchema>;
export const FiscalSettingsListSchema = z
  .object({ items: z.array(FiscalSettingsSchema) })
  .meta({ id: 'FiscalSettingsList' });
export type FiscalSettingsList = z.infer<typeof FiscalSettingsListSchema>;

/**
 * `PUT /fiscal/settings/:legalEntityId` (`fiscal.settings.manage`, rede). `version` 0 cria a configuração; depois,
 * a versão atual (trava otimista). Para ligar a emissão, a inscrição, o município e o serviço são obrigatórios.
 */
export const FiscalSettingsUpdateRequestSchema = z
  .object({
    version: z.number().int().min(0),
    enabled: z.boolean(),
    municipalRegistration: nullableFormField(cleanText(1, 20)).default(null),
    municipalityCode: municipalityCode.nullable().default(null),
    taxRegime: FiscalTaxRegimeSchema.default('lucro_real'),
    serviceCode: serviceCode.nullable().default(null),
    serviceDescription: nullableFormField(cleanMultilineText(3, 1000)).default(null),
    issRate: PercentSchema.refine((v) => Number(v) <= 5, 'O ISS vai de 0 a 5%'),
    cbsRate: PercentSchema.default('0.90'),
    ibsRate: PercentSchema.default('0.10'),
  })
  .superRefine((v, ctx) => {
    if (!v.enabled) return;
    for (const field of ['municipalRegistration', 'municipalityCode', 'serviceCode', 'serviceDescription'] as const) {
      if (!v[field]) ctx.addIssue({ code: 'custom', path: [field], message: 'Obrigatório para ligar a emissão' });
    }
  })
  .meta({ id: 'FiscalSettingsUpdateRequest' });
export type FiscalSettingsUpdateRequest = z.input<typeof FiscalSettingsUpdateRequestSchema>;

export const FISCAL_DOCUMENT_STATUSES = ['queued', 'processing', 'authorized', 'rejected', 'cancelled'] as const;
export const FiscalDocumentStatusSchema = z.enum(FISCAL_DOCUMENT_STATUSES, { error: 'Selecione a situação' });
export type FiscalDocumentStatus = z.infer<typeof FiscalDocumentStatusSchema>;
export const FISCAL_DOCUMENT_STATUS_LABELS: Record<FiscalDocumentStatus, string> = {
  queued: 'Na fila',
  processing: 'Emitindo',
  authorized: 'Autorizada',
  rejected: 'Rejeitada',
  cancelled: 'Cancelada',
};

export const FiscalDocumentSchema = z
  .object({
    id: UuidSchema,
    kind: z.literal('nfse'),
    status: FiscalDocumentStatusSchema,
    /** O emissor que processou (nulo enquanto está na fila). */
    environment: FiscalEnvironmentSchema.nullable(),
    sale: z.object({ id: UuidSchema, number: z.number().int().min(1).nullable() }),
    unit: z.object({ id: UuidSchema, name: z.string() }),
    legalEntity: z.object({ id: UuidSchema, cnpj: z.string(), corporateName: z.string() }),
    /** Tomador: a pessoa pagadora (nome civil) ou a empresa (razão social). Sem CPF na resposta. */
    taker: z.object({ kind: z.enum(['person', 'company']), name: z.string() }),
    amount: MoneyValueSchema,
    issRate: PercentValueSchema,
    issAmount: MoneyValueSchema,
    cbsRate: PercentValueSchema,
    cbsAmount: MoneyValueSchema,
    ibsRate: PercentValueSchema,
    ibsAmount: MoneyValueSchema,
    serviceCode: z.string(),
    /** Número e chave de acesso da nota autorizada. */
    number: z.string().nullable(),
    accessKey: z.string().nullable(),
    issuedAt: IsoDateTimeSchema.nullable(),
    attempts: z.number().int().min(0),
    rejection: z.object({ code: z.string(), message: z.string() }).nullable(),
    cancelled: PersonStampSchema.extend({ reason: z.string() }).nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .meta({ id: 'FiscalDocument' });
export type FiscalDocument = z.infer<typeof FiscalDocumentSchema>;

export const FiscalDocumentListQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  status: FiscalDocumentStatusSchema.optional(),
  saleId: z.uuid().optional(),
});
export type FiscalDocumentListQuery = z.input<typeof FiscalDocumentListQuerySchema>;
export const FiscalDocumentPageSchema = pageOf(FiscalDocumentSchema).meta({ id: 'FiscalDocumentPage' });
export type FiscalDocumentPage = z.infer<typeof FiscalDocumentPageSchema>;

/** `POST /fiscal/documents` (`fiscal.write`): põe na fila a nota de uma venda paga sem nota válida. */
export const FiscalDocumentCreateRequestSchema = z
  .object({ saleId: UuidSchema })
  .meta({ id: 'FiscalDocumentCreateRequest' });
export type FiscalDocumentCreateRequest = z.input<typeof FiscalDocumentCreateRequestSchema>;

/** `POST /fiscal/documents/:id/cancel` (`fiscal.write`): motivo de 15 a 255 caracteres (padrão nacional). */
export const FiscalDocumentCancelRequestSchema = z
  .object({ reason: cleanText(15, 255) })
  .meta({ id: 'FiscalDocumentCancelRequest' });
export type FiscalDocumentCancelRequest = z.input<typeof FiscalDocumentCancelRequestSchema>;

/** `POST /fiscal/documents/:id/retry` (`fiscal.write`): a rejeitada volta para a fila. */
export const FiscalDocumentRetryRequestSchema = z.object({ version: VersionSchema.optional() }).meta({
  id: 'FiscalDocumentRetryRequest',
});
export type FiscalDocumentRetryRequest = z.input<typeof FiscalDocumentRetryRequestSchema>;
