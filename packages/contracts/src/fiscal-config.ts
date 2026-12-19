import { z } from 'zod';
import { cleanText, IsoDateTimeSchema, PersonStampSchema, UuidSchema } from './common.js';
import { PercentSchema, PercentValueSchema } from './finance.js';
import { MoneyValueSchema } from './money.js';
import {
  FISCAL_DESCRIPTION_FIELDS,
  FISCAL_ITEM_TEMPLATE_MAX_LENGTH,
  FISCAL_NOTE_TEMPLATE_MAX_LENGTH,
  validateFiscalTemplates,
} from './fiscal-description.js';
import { FiscalDocumentStatusSchema, FiscalEnvironmentSchema, FiscalNationalEnvironmentSchema } from './fiscal.js';

/*
 * Configuração fiscal ampliada (0.60.0, ADR-0049; pedido do proprietário de 15/12/2026): dados do estabelecimento,
 * descrição automática, numeração da DPS por CNPJ, série e ambiente, parâmetros do IBS e da CBS por vigência, prévia
 * da nota e diagnóstico. Ler: `fiscal.settings.manage` (rede) na configuração; `fiscal.read` na prévia e no conteúdo
 * da nota. Os dados reais da empresa (CNPJ, inscrição) entram só pela tela, em produção.
 */

const date = z.iso.date({ error: 'Use uma data no formato AAAA-MM-DD' });
const digits = (n: number, label: string) =>
  z
    .string({ error: `Informe ${label}` })
    .trim()
    .regex(new RegExp(`^\\d{${n}}$`), `Use os ${n} dígitos d${label}`);

// ---------------------------------------------------------------- descrição automática

export const FiscalDescriptionFieldSchema = z.enum(FISCAL_DESCRIPTION_FIELDS);

/** `GET /fiscal/settings/:legalEntityId/description`. `isDefault`: ainda não gravada (valem os padrões). */
export const FiscalDescriptionConfigSchema = z
  .object({
    legalEntityId: UuidSchema,
    noteTemplate: z.string(),
    itemTemplate: z.string(),
    fields: z.array(FiscalDescriptionFieldSchema),
    groupItems: z.boolean(),
    isDefault: z.boolean(),
    version: z.number().int().min(0),
    updated: PersonStampSchema.nullable(),
  })
  .meta({ id: 'FiscalDescriptionConfig' });
export type FiscalDescriptionConfig = z.infer<typeof FiscalDescriptionConfigSchema>;

/** `PUT /fiscal/settings/:legalEntityId/description` (`fiscal.settings.manage`, rede): `version` 0 cria. */
export const FiscalDescriptionConfigUpdateSchema = z
  .object({
    version: z.number().int().min(0),
    noteTemplate: z.string().trim().min(1, 'Informe o modelo da nota').max(FISCAL_NOTE_TEMPLATE_MAX_LENGTH),
    itemTemplate: z.string().trim().min(1, 'Informe o modelo da linha').max(FISCAL_ITEM_TEMPLATE_MAX_LENGTH),
    fields: z
      .array(FiscalDescriptionFieldSchema)
      .max(FISCAL_DESCRIPTION_FIELDS.length)
      .refine((f) => new Set(f).size === f.length, 'Campo repetido'),
    groupItems: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    for (const issue of validateFiscalTemplates(v.noteTemplate, v.itemTemplate)) {
      ctx.addIssue({
        code: 'custom',
        path: [issue.template === 'note' ? 'noteTemplate' : 'itemTemplate'],
        message: issue.message,
      });
    }
  })
  .meta({ id: 'FiscalDescriptionConfigUpdate' });
export type FiscalDescriptionConfigUpdate = z.input<typeof FiscalDescriptionConfigUpdateSchema>;

// ---------------------------------------------------------------- numeração da DPS

export const FiscalDpsEnvironmentSchema = z.enum(['homologation', 'production']);
export type FiscalDpsEnvironment = z.infer<typeof FiscalDpsEnvironmentSchema>;

export const FiscalDpsSequenceSchema = z.object({
  environment: FiscalDpsEnvironmentSchema,
  series: z.string(),
  /** Próximo número a reservar (só avança; nunca reinicia na virada do ano). */
  nextNumber: z.number().int().min(1),
  /** Último número reservado para uma nota (nulo: série ainda sem uso). */
  lastUsedNumber: z.number().int().min(1).nullable(),
  /** A última nota autorizada nesta série: número da DPS, número oficial da NFS-e e quando. */
  lastAuthorized: z
    .object({ dpsNumber: z.number().int().min(1), nfseNumber: z.string(), issuedAt: IsoDateTimeSchema })
    .nullable(),
  /** Última transmissão (tentativa de envio) nesta série. */
  lastTransmissionAt: IsoDateTimeSchema.nullable(),
  /** Série e ambiente em uso agora na configuração. */
  current: z.boolean(),
});
export type FiscalDpsSequence = z.infer<typeof FiscalDpsSequenceSchema>;

export const FiscalDpsHistoryItemSchema = z.object({
  documentId: UuidSchema,
  /** Reservas anteriores ao registro do ambiente podem não ter chegado à autorização. */
  environment: FiscalDpsEnvironmentSchema.nullable(),
  series: z.string(),
  dpsNumber: z.number().int().min(1),
  status: FiscalDocumentStatusSchema,
  /** Número oficial da NFS-e (separado do número da DPS). */
  nfseNumber: z.string().nullable(),
  transmittedAt: IsoDateTimeSchema.nullable(),
  issuedAt: IsoDateTimeSchema.nullable(),
});

/** `GET /fiscal/settings/:legalEntityId/dps` (`fiscal.settings.manage`, rede). */
export const FiscalDpsStateSchema = z
  .object({
    legalEntityId: UuidSchema,
    environment: FiscalNationalEnvironmentSchema,
    sequences: z.array(FiscalDpsSequenceSchema),
    /** As 30 DPS mais recentes do CNPJ (todas as séries e ambientes). */
    history: z.array(FiscalDpsHistoryItemSchema),
  })
  .meta({ id: 'FiscalDpsState' });
export type FiscalDpsState = z.infer<typeof FiscalDpsStateSchema>;

// ---------------------------------------------------------------- IBS e CBS por vigência

/**
 * Alíquotas nominais do IBS e da CBS por vigência (LC 214/2025). Da rede; o município é opcional (nulo = todos).
 * Nada fixo no código: o administrador cadastra cada período com a fundamentação, e a competência da nota escolhe.
 * Corrigir = revogar e cadastrar de novo (a linha usada numa nota continua no retrato dela).
 */
export const FiscalTaxRateSchema = z
  .object({
    id: UuidSchema,
    validFrom: date,
    validTo: date.nullable(),
    municipalityCode: z.string().nullable(),
    cbsRate: PercentValueSchema,
    ibsStateRate: PercentValueSchema,
    ibsMunicipalRate: PercentValueSchema,
    /** Excluir o ISS da base (vISSQN). */
    excludeIss: z.boolean(),
    /** Excluir o PIS e a COFINS da base (até 2026, quando informados). */
    excludePisCofins: z.boolean(),
    /**
     * O IBS e a CBS somam ao total da nota (vTotNF = vLiq + vCBS + vIBSTot, a partir de 2027 pelo leiaute). Falso:
     * informativos, sem mudar o valor cobrado.
     */
    addsToNoteTotal: z.boolean(),
    legalBasis: z.string(),
    source: z.string().nullable(),
    created: PersonStampSchema,
    revoked: PersonStampSchema.extend({ reason: z.string() }).nullable(),
  })
  .meta({ id: 'FiscalTaxRate' });
export type FiscalTaxRate = z.infer<typeof FiscalTaxRateSchema>;

const periodRefine = (v: { validFrom: string; validTo: string | null }, ctx: z.RefinementCtx) => {
  if (v.validTo && v.validTo < v.validFrom) {
    ctx.addIssue({ code: 'custom', path: ['validTo'], message: 'O fim vem depois do início' });
  }
};

export const FiscalTaxRateCreateSchema = z
  .object({
    validFrom: date,
    validTo: date.nullable().default(null),
    municipalityCode: digits(7, 'o código IBGE do município').nullable().default(null),
    cbsRate: PercentSchema,
    ibsStateRate: PercentSchema,
    ibsMunicipalRate: PercentSchema,
    excludeIss: z.boolean().default(true),
    excludePisCofins: z.boolean().default(false),
    addsToNoteTotal: z.boolean().default(false),
    legalBasis: cleanText(5, 500),
    source: cleanText(3, 500).nullable().default(null),
  })
  .superRefine(periodRefine)
  .meta({ id: 'FiscalTaxRateCreate' });
export type FiscalTaxRateCreate = z.input<typeof FiscalTaxRateCreateSchema>;

/** Reduções por classificação tributária (cClassTrib), por vigência. */
export const FiscalTaxClassificationSchema = z
  .object({
    id: UuidSchema,
    cst: z.string(),
    classCode: z.string(),
    description: z.string(),
    cbsReduction: PercentValueSchema,
    ibsStateReduction: PercentValueSchema,
    ibsMunicipalReduction: PercentValueSchema,
    /** NBS a que a classificação se aplica (vazio = não confere). O diagnóstico avisa se a NBS do CNPJ não está aqui. */
    nbsCodes: z.array(z.string()),
    validFrom: date,
    validTo: date.nullable(),
    legalBasis: z.string(),
    created: PersonStampSchema,
    revoked: PersonStampSchema.extend({ reason: z.string() }).nullable(),
  })
  .meta({ id: 'FiscalTaxClassification' });
export type FiscalTaxClassification = z.infer<typeof FiscalTaxClassificationSchema>;

export const FiscalTaxClassificationCreateSchema = z
  .object({
    cst: digits(3, 'o CST do IBS e da CBS'),
    classCode: digits(6, 'a classificação tributária (cClassTrib)'),
    description: cleanText(3, 300),
    cbsReduction: PercentSchema,
    ibsStateReduction: PercentSchema,
    ibsMunicipalReduction: PercentSchema,
    nbsCodes: z
      .array(digits(9, 'o código NBS'))
      .max(50, 'Até 50 códigos NBS')
      .refine((c) => new Set(c).size === c.length, 'Código NBS repetido')
      .default([]),
    validFrom: date,
    validTo: date.nullable().default(null),
    legalBasis: cleanText(5, 500),
  })
  .superRefine((v, ctx) => {
    periodRefine(v, ctx);
    if (!v.classCode.startsWith(v.cst)) {
      ctx.addIssue({
        code: 'custom',
        path: ['classCode'],
        message: 'Os 3 primeiros dígitos da classificação são o CST',
      });
    }
  })
  .meta({ id: 'FiscalTaxClassificationCreate' });
export type FiscalTaxClassificationCreate = z.input<typeof FiscalTaxClassificationCreateSchema>;

/** `POST /fiscal/tax-rates/:id/revoke` e `/fiscal/tax-classifications/:id/revoke`. */
export const FiscalTaxRevokeSchema = z.object({ reason: cleanText(5, 300) }).meta({ id: 'FiscalTaxRevoke' });
export type FiscalTaxRevoke = z.input<typeof FiscalTaxRevokeSchema>;

export const FiscalTaxRulesSchema = z
  .object({ rates: z.array(FiscalTaxRateSchema), classifications: z.array(FiscalTaxClassificationSchema) })
  .meta({ id: 'FiscalTaxRules' });
export type FiscalTaxRules = z.infer<typeof FiscalTaxRulesSchema>;

// ---------------------------------------------------------------- conteúdo e prévia da nota

export const FiscalNoteLineSchema = z.object({
  number: z.number().int().min(1),
  kind: z.enum(['vaccine', 'service']),
  name: z.string(),
  manufacturer: z.string().nullable(),
  lotNumber: z.string().nullable(),
  expiresOn: date.nullable(),
  applied: z.boolean(),
  appliedOn: date.nullable(),
  packageName: z.string().nullable(),
  quantity: z.number().int().min(1),
  unitPrice: MoneyValueSchema,
  discount: MoneyValueSchema,
  total: MoneyValueSchema,
});
export type FiscalNoteLine = z.infer<typeof FiscalNoteLineSchema>;

const TaxPartSchema = z.object({
  nominalRate: PercentValueSchema,
  reduction: PercentValueSchema,
  effectiveRate: PercentValueSchema,
  amount: MoneyValueSchema,
});

export const FiscalNoteTaxesSchema = z.object({
  /** Competência (AAAA-MM-DD, no fuso da unidade). */
  competence: date,
  iss: z.object({ base: MoneyValueSchema, rate: PercentValueSchema, amount: MoneyValueSchema, withheld: z.boolean() }),
  /** Nulo: sem regra do IBS/CBS cadastrada para a competência ou sem a classificação. */
  ibsCbs: z
    .object({
      base: MoneyValueSchema,
      cbs: TaxPartSchema,
      ibsState: TaxPartSchema,
      ibsMunicipal: TaxPartSchema,
      total: MoneyValueSchema,
      cst: z.string(),
      classCode: z.string(),
      legalBasis: z.string(),
    })
    .nullable(),
  /** Tributos aproximados da Lei 12.741/2012 (nulo: sem tabela válida). */
  approximate: z
    .object({
      federalRate: PercentValueSchema,
      stateRate: PercentValueSchema,
      municipalRate: PercentValueSchema,
      federal: MoneyValueSchema,
      state: MoneyValueSchema,
      municipal: MoneyValueSchema,
      source: z.string(),
      version: z.string().nullable(),
    })
    .nullable(),
});
export type FiscalNoteTaxes = z.infer<typeof FiscalNoteTaxesSchema>;

export const FiscalIssueSchema = z.object({
  level: z.enum(['error', 'warning']),
  code: z.string(),
  message: z.string(),
});
export type FiscalIssue = z.infer<typeof FiscalIssueSchema>;

/**
 * `GET /fiscal/documents/:id/content` (`fiscal.read`): o retrato imutável da nota (a descrição, as linhas com lote e
 * validade e os tributos), gravado quando a nota saiu da fila. Nulo enquanto a nota não foi preparada.
 */
export const FiscalDocumentContentSchema = z
  .object({
    documentId: UuidSchema,
    snapshot: z
      .object({
        createdAt: IsoDateTimeSchema,
        description: z.string(),
        additionalInfo: z.string().nullable(),
        mode: z.enum(['full', 'compact', 'split']),
        lines: z.array(FiscalNoteLineSchema),
        taxes: FiscalNoteTaxesSchema,
      })
      .nullable(),
  })
  .meta({ id: 'FiscalDocumentContent' });
export type FiscalDocumentContent = z.infer<typeof FiscalDocumentContentSchema>;

/**
 * `POST /fiscal/previews` (`fiscal.read` na unidade da venda): a prévia da nota de uma venda confirmada ou, com
 * `entitlementId` (0.74.0), a da nota de uma dose de pacote.
 */
export const FiscalPreviewRequestSchema = z
  .object({ saleId: UuidSchema, entitlementId: UuidSchema.optional() })
  .meta({ id: 'FiscalPreviewRequest' });
export type FiscalPreviewRequest = z.input<typeof FiscalPreviewRequestSchema>;

export const FiscalPreviewSchema = z
  .object({
    /** Sempre verdadeiro: a prévia não é nota e não tem valor fiscal. */
    preview: z.literal(true),
    /** Onde a nota sairia: simulação, Produção Restrita ou produção. */
    environment: FiscalEnvironmentSchema.nullable(),
    sale: z.object({ id: UuidSchema, number: z.number().int().min(1).nullable(), paid: z.boolean() }),
    unit: z.object({ id: UuidSchema, name: z.string() }),
    provider: z.object({
      legalEntityId: UuidSchema,
      cnpj: z.string(),
      corporateName: z.string(),
      municipalRegistration: z.string().nullable(),
      municipalityCode: z.string().nullable(),
    }),
    /** Tomador com o documento mascarado. */
    taker: z
      .object({ kind: z.enum(['person', 'company']), name: z.string(), document: z.string().nullable() })
      .nullable(),
    description: z.string().nullable(),
    additionalInfo: z.string().nullable(),
    mode: z.enum(['full', 'compact', 'split']).nullable(),
    lines: z.array(FiscalNoteLineSchema),
    totals: z.object({ gross: MoneyValueSchema, discount: MoneyValueSchema, total: MoneyValueSchema }),
    taxes: FiscalNoteTaxesSchema.nullable(),
    /** A série e o próximo número da DPS (não reservados pela prévia). */
    dps: z
      .object({ environment: FiscalDpsEnvironmentSchema, series: z.string(), nextNumber: z.number().int() })
      .nullable(),
    existingDocument: z.object({ id: UuidSchema, status: FiscalDocumentStatusSchema }).nullable(),
    issues: z.array(FiscalIssueSchema),
    /** Sem erro, venda paga e sem nota válida: pode pôr na fila. */
    canEmit: z.boolean(),
  })
  .meta({ id: 'FiscalPreview' });
export type FiscalPreview = z.infer<typeof FiscalPreviewSchema>;

// ---------------------------------------------------------------- diagnóstico

export const FISCAL_DIAGNOSTIC_STATUSES = ['ok', 'warning', 'error', 'disabled'] as const;
export const FiscalDiagnosticStatusSchema = z.enum(FISCAL_DIAGNOSTIC_STATUSES);
export type FiscalDiagnosticStatus = z.infer<typeof FiscalDiagnosticStatusSchema>;
export const FISCAL_DIAGNOSTIC_STATUS_LABELS: Record<FiscalDiagnosticStatus, string> = {
  ok: 'Configurado e validado',
  warning: 'Com pendência',
  error: 'Erro: a emissão não sai',
  disabled: 'Desativado',
};

export const FISCAL_DIAGNOSTIC_CHECKS = [
  'certificate',
  'municipal_registration',
  'tax_regime',
  'service_code',
  'nbs',
  'dps_series',
  'dps_numbering',
  'iss',
  'ibs_cbs',
  'tax_classification',
  'approximate_taxes',
  'description',
  'issuer_channel',
  'municipality',
  'environment',
] as const;
export const FiscalDiagnosticCheckSchema = z.enum(FISCAL_DIAGNOSTIC_CHECKS);
export type FiscalDiagnosticCheck = z.infer<typeof FiscalDiagnosticCheckSchema>;

export const FiscalDiagnosticItemSchema = z.object({
  check: FiscalDiagnosticCheckSchema,
  label: z.string(),
  status: FiscalDiagnosticStatusSchema,
  message: z.string(),
  /** Como resolver (nulo quando está tudo certo). */
  fix: z.string().nullable(),
});

/** `GET /fiscal/diagnostics` (`fiscal.settings.manage`, rede): um painel por CNPJ, só com conferências locais. */
export const FiscalDiagnosticsSchema = z
  .object({
    checkedAt: IsoDateTimeSchema,
    items: z.array(
      z.object({
        legalEntityId: UuidSchema,
        cnpj: z.string(),
        corporateName: z.string(),
        status: FiscalDiagnosticStatusSchema,
        checks: z.array(FiscalDiagnosticItemSchema),
      }),
    ),
  })
  .meta({ id: 'FiscalDiagnostics' });
export type FiscalDiagnostics = z.infer<typeof FiscalDiagnosticsSchema>;
