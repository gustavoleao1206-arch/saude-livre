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
import { IsoDateSchema } from './patients.js';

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

/*
 * Emissor nacional por CNPJ (0.24.0, ADR-0020, C-21b): os campos da DPS v1.01 que a configuração ainda não tinha.
 * O código de tributação nacional (cTribNac) é o `serviceCode`; o município (cLocEmi e local da prestação) é o
 * `municipalityCode`; a inscrição municipal (IM) é a `municipalRegistration`.
 */
export const FISCAL_NATIONAL_ENVIRONMENTS = ['disabled', 'homologation', 'production'] as const;
export const FiscalNationalEnvironmentSchema = z.enum(FISCAL_NATIONAL_ENVIRONMENTS, {
  error: 'Selecione o ambiente do emissor nacional',
});
export type FiscalNationalEnvironment = z.infer<typeof FiscalNationalEnvironmentSchema>;
export const FISCAL_NATIONAL_ENVIRONMENT_LABELS: Record<FiscalNationalEnvironment, string> = {
  disabled: 'Desligado',
  homologation: 'Produção Restrita (testes, sem valor fiscal)',
  production: 'Produção (nota com valor fiscal)',
};

/** Regime especial de tributação municipal (regEspTrib). */
export const FISCAL_SPECIAL_TAX_REGIMES = ['0', '1', '2', '3', '4', '5', '6', '9'] as const;
export const FiscalSpecialTaxRegimeSchema = z.enum(FISCAL_SPECIAL_TAX_REGIMES, {
  error: 'Selecione o regime especial de tributação',
});
export type FiscalSpecialTaxRegime = z.infer<typeof FiscalSpecialTaxRegimeSchema>;
export const FISCAL_SPECIAL_TAX_REGIME_LABELS: Record<FiscalSpecialTaxRegime, string> = {
  '0': 'Nenhum',
  '1': 'Ato cooperado (cooperativa)',
  '2': 'Estimativa',
  '3': 'Microempresa municipal',
  '4': 'Notário ou registrador',
  '5': 'Profissional autônomo',
  '6': 'Sociedade de profissionais',
  '9': 'Outros',
};

/**
 * Indicador da operação (cIndOp) sugerido para a vacinação: "serviço prestado fisicamente sobre a pessoa",
 * fornecido no estabelecimento do prestador (tabela do Anexo I). O contador confirma.
 */
export const FISCAL_SUGGESTED_OPERATION_INDICATOR = '030101';
/** Maior número de DPS (15 dígitos). */
export const FISCAL_DPS_MAX_NUMBER = 999_999_999_999_999;
/** Maior série da faixa do aplicativo próprio do contribuinte (Anexo I, E0010; 0.60.0, ADR-0049). */
export const FISCAL_DPS_OWN_APP_MAX_SERIES = 49_999;

/** Para séries já validadas. O identificador nacional preenche a série com zeros até cinco posições. */
export function canonicalDpsSeries(series: string): string {
  return series.replace(/^0+(?=\d)/, '');
}

const digits = (n: number, label: string) =>
  z
    .string({ error: `Informe ${label}` })
    .trim()
    .regex(new RegExp(`^\\d{${n}}$`), `Use os ${n} dígitos d${label}`);

/** Percentuais aproximados dos tributos (Lei 12.741; pTotTrib da DPS), por esfera. */
export const FiscalApproximateTaxesSchema = z.object({
  federal: PercentSchema,
  state: PercentSchema,
  municipal: PercentSchema,
});
const FiscalApproximateTaxesValueSchema = z.object({
  federal: PercentValueSchema,
  state: PercentValueSchema,
  municipal: PercentValueSchema,
});

/** Classificação do IBS e da CBS (NT 009): CST, cClassTrib e, quando há tributação a declarar, o cIndOp. */
const FiscalIbsCbsValueSchema = z.object({
  cst: z.string().nullable(),
  classCode: z.string().nullable(),
  operationIndicator: z.string().nullable(),
});

/** Resposta: o emissor nacional do CNPJ. */
export const FiscalNationalSettingsSchema = z
  .object({
    environment: FiscalNationalEnvironmentSchema,
    /** Código NBS do serviço (cNBS, 9 dígitos), obrigatório com o grupo IBS/CBS (E0322). */
    nbsCode: z.string().nullable(),
    specialTaxRegime: FiscalSpecialTaxRegimeSchema,
    /** Série da DPS (até 5 dígitos), da faixa do aplicativo do contribuinte. */
    dpsSeries: z.string().nullable(),
    /** Próximo número de DPS da série (sequencial por CNPJ e série; avança a cada nota emitida). */
    dpsNextNumber: z.number().int().min(1),
    /** Informar a alíquota do ISS (pAliq) na DPS: só quando o convênio do município não está ativo (E0617, E0619). */
    sendIssRate: z.boolean(),
    approximateTaxes: FiscalApproximateTaxesValueSchema.nullable(),
    ibsCbs: FiscalIbsCbsValueSchema,
  })
  .meta({ id: 'FiscalNationalSettings' });
export type FiscalNationalSettings = z.infer<typeof FiscalNationalSettingsSchema>;

/**
 * Pedido: o emissor nacional do CNPJ. Fora do `disabled`, o serviço exige ainda o município, o serviço, a descrição,
 * o certificado A1 ativo e um regime fora do Simples (F7); a produção só liga com a trava do servidor aberta.
 */
export const FiscalNationalSettingsUpdateSchema = z
  .object({
    environment: FiscalNationalEnvironmentSchema.default('disabled'),
    /** Confirmação do gestor para o CNPJ, regime e competência na gravação em produção. Nunca herdada. */
    productionChannelConfirmed: z.boolean().optional(),
    nbsCode: digits(9, 'o código NBS').nullable().default(null),
    specialTaxRegime: FiscalSpecialTaxRegimeSchema.default('0'),
    dpsSeries: z
      .string({ error: 'Informe a série da DPS' })
      .trim()
      // Anexo I v1.01 e v1.02, regra E0010: o aplicativo do contribuinte usa as séries 00001 a 49999 (50000 a 89999 são
      // do Emissor Móvel, do Emissor Web e da transcrição manual). Até a 0.59.0 aceitava até 89999. 0.60.0, ADR-0049.
      .regex(/^(?:\d{1,4}|[0-4]\d{4})$/, 'O aplicativo próprio usa as séries 1 a 49999 (E0010)')
      .refine((v) => Number(v) > 0, 'A série não pode ser zero')
      .nullable()
      .default(null),
    /**
     * Só avança: na mesma série, um número menor que o gravado é ignorado (os anteriores já podem ter virado nota,
     * E0014). Serve para continuar a numeração de outro emissor.
     */
    dpsNextNumber: z
      .number({ error: 'Informe o próximo número da DPS' })
      .int('Use um número inteiro')
      .min(1, 'O número começa em 1')
      .max(FISCAL_DPS_MAX_NUMBER, 'O número da DPS tem até 15 dígitos')
      .default(1),
    sendIssRate: z.boolean().default(false),
    approximateTaxes: FiscalApproximateTaxesSchema.nullable().default(null),
    ibsCbs: z
      .object({
        cst: digits(3, 'o CST do IBS e da CBS').nullable().default(null),
        classCode: digits(6, 'a classificação tributária (cClassTrib)').nullable().default(null),
        operationIndicator: digits(6, 'o indicador da operação (cIndOp)').nullable().default(null),
      })
      .default({ cst: null, classCode: null, operationIndicator: null }),
  })
  .superRefine((v, ctx) => {
    if (v.ibsCbs.cst && v.ibsCbs.classCode && !v.ibsCbs.classCode.startsWith(v.ibsCbs.cst)) {
      ctx.addIssue({
        code: 'custom',
        path: ['ibsCbs', 'classCode'],
        message: 'Os 3 primeiros dígitos da classificação são o CST (E0959)',
      });
    }
    if (v.environment === 'disabled') return;
    const required: [readonly (string | number)[], unknown][] = [
      [['nbsCode'], v.nbsCode],
      [['dpsSeries'], v.dpsSeries],
      [['approximateTaxes'], v.approximateTaxes],
      [['ibsCbs', 'cst'], v.ibsCbs.cst],
      [['ibsCbs', 'classCode'], v.ibsCbs.classCode],
    ];
    for (const [path, value] of required) {
      if (value === null)
        ctx.addIssue({ code: 'custom', path: [...path], message: 'Obrigatório para ligar o emissor nacional' });
    }
  })
  .meta({ id: 'FiscalNationalSettingsUpdate' });
export type FiscalNationalSettingsUpdate = z.input<typeof FiscalNationalSettingsUpdateSchema>;

/*
 * Dados do estabelecimento (0.60.0, ADR-0049): CNAE, código municipal, ISS retido, natureza, município de incidência,
 * canal de emissão e espera pela aplicação. Os dados reais da empresa entram só pela tela, em produção.
 */

/** Natureza da operação do ISS (tribISSQN do leiaute nacional). A v1 da DPS emite só a tributável. */
export const FISCAL_OPERATION_NATURES = ['taxable', 'immune', 'export', 'non_incidence'] as const;
export const FiscalOperationNatureSchema = z.enum(FISCAL_OPERATION_NATURES, { error: 'Selecione a natureza' });
export type FiscalOperationNature = z.infer<typeof FiscalOperationNatureSchema>;
export const FISCAL_OPERATION_NATURE_LABELS: Record<FiscalOperationNature, string> = {
  taxable: 'Tributável',
  immune: 'Imunidade',
  export: 'Exportação de serviço',
  non_incidence: 'Não incidência',
};

/**
 * Canal de emissão do CNPJ (o provedor fiscal por município e estabelecimento). Só a API nacional (Sefin Nacional)
 * está integrada; o sistema da prefeitura fica registrado como canal, sem integração, até a confirmação oficial.
 */
export const FISCAL_ISSUER_CHANNELS = ['national_api', 'municipal_system'] as const;
export const FiscalIssuerChannelSchema = z.enum(FISCAL_ISSUER_CHANNELS, { error: 'Selecione o canal de emissão' });
export type FiscalIssuerChannel = z.infer<typeof FiscalIssuerChannelSchema>;
export const FISCAL_ISSUER_CHANNEL_LABELS: Record<FiscalIssuerChannel, string> = {
  national_api: 'API da NFS-e Nacional (Sefin Nacional)',
  municipal_system: 'Sistema da prefeitura (sem integração)',
};

/** Espera máxima pela aplicação antes de emitir a nota da venda com aplicação imediata (minutos; 0 = não espera). */
export const FISCAL_APPLICATION_WAIT_MAX_MINUTES = 24 * 60;

/**
 * Quando sai a nota do pacote (0.74.0, ADR-0055 §4). `payment`: uma nota da venda, na quitação. `application`: uma nota
 * por dose aplicada, e o que não é pacote sai na quitação. A escolha é gravada na venda quando ela é quitada.
 */
export const FISCAL_PACKAGE_NOTE_TIMINGS = ['payment', 'application'] as const;
export const FiscalPackageNoteTimingSchema = z.enum(FISCAL_PACKAGE_NOTE_TIMINGS, {
  error: 'Selecione quando sai a nota do pacote',
});
export type FiscalPackageNoteTiming = z.infer<typeof FiscalPackageNoteTimingSchema>;
export const FISCAL_PACKAGE_NOTE_TIMING_LABELS: Record<FiscalPackageNoteTiming, string> = {
  payment: 'No pagamento da venda',
  application: 'Em cada dose aplicada',
};

export const FiscalEstablishmentSchema = z
  .object({
    /** CNAE (7 dígitos, sem máscara: 8630506 para 8630-5/06). */
    cnae: z.string().nullable(),
    /** Código de tributação municipal (cTribMun, 3 dígitos), quando o município pede. */
    municipalTaxCode: z.string().nullable(),
    /** ISS retido pelo tomador como padrão (só vale quando o tomador é empresa). */
    issWithheld: z.boolean(),
    operationNature: FiscalOperationNatureSchema,
    /** Município de incidência do ISS (IBGE); nulo = o município do CNPJ. */
    incidenceMunicipalityCode: z.string().nullable(),
    issuerChannel: FiscalIssuerChannelSchema,
    applicationWaitMinutes: z.number().int().min(0).max(FISCAL_APPLICATION_WAIT_MAX_MINUTES),
    /** 0.74.0. A API sempre envia; opcional para não quebrar clientes e mocks anteriores. */
    packageNoteTiming: FiscalPackageNoteTimingSchema.optional(),
  })
  .meta({ id: 'FiscalEstablishment' });
export type FiscalEstablishment = z.infer<typeof FiscalEstablishmentSchema>;

export const FiscalEstablishmentUpdateSchema = z
  .object({
    cnae: digits(7, 'o CNAE').nullable().default(null),
    municipalTaxCode: digits(3, 'o código de tributação municipal').nullable().default(null),
    issWithheld: z.boolean().default(false),
    operationNature: FiscalOperationNatureSchema.default('taxable'),
    incidenceMunicipalityCode: digits(7, 'o código IBGE do município de incidência').nullable().default(null),
    issuerChannel: FiscalIssuerChannelSchema.default('national_api'),
    applicationWaitMinutes: z
      .number({ error: 'Informe os minutos' })
      .int('Use minutos inteiros')
      .min(0, 'De 0 a 1.440 minutos')
      .max(FISCAL_APPLICATION_WAIT_MAX_MINUTES, 'De 0 a 1.440 minutos')
      .default(0),
    /** 0.74.0. Ausente: mantém o que está gravado. Vale para as vendas quitadas a partir da mudança. */
    packageNoteTiming: FiscalPackageNoteTimingSchema.optional(),
  })
  .meta({ id: 'FiscalEstablishmentUpdate' });
export type FiscalEstablishmentUpdate = z.input<typeof FiscalEstablishmentUpdateSchema>;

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
    /** Há certificado A1 ativo para o CNPJ (0.15.0, ADR-0020). */
    certificateConfigured: z.boolean(),
    /**
     * Fim da validade do certificado ativo (nulo sem certificado). A API sempre envia; opcional no contrato para não
     * quebrar clientes e mocks anteriores à 0.15.0.
     */
    certificateExpiresAt: IsoDateTimeSchema.nullable().optional(),
    /**
     * Emissor nacional do CNPJ (0.24.0). A API sempre envia; opcional no contrato para não quebrar clientes e mocks
     * anteriores à 0.24.0.
     */
    national: FiscalNationalSettingsSchema.optional(),
    /**
     * Dados do estabelecimento (0.60.0, ADR-0049). A API sempre envia; opcional no contrato para não quebrar clientes e
     * mocks anteriores à 0.60.0.
     */
    establishment: FiscalEstablishmentSchema.optional(),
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
    /** Emissor nacional (0.24.0). Ausente: mantém o que está gravado (clientes anteriores à 0.24.0). */
    national: FiscalNationalSettingsUpdateSchema.optional(),
    /** Dados do estabelecimento (0.60.0). Ausente: mantém o que está gravado (clientes anteriores à 0.60.0). */
    establishment: FiscalEstablishmentUpdateSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.national && v.national.environment !== 'disabled') {
      if (v.taxRegime === 'simples_nacional') {
        ctx.addIssue({
          code: 'custom',
          path: ['national', 'environment'],
          message: 'O emissor nacional ainda não atende o Simples Nacional',
        });
      }
      for (const field of ['municipalityCode', 'serviceCode', 'serviceDescription'] as const) {
        if (!v[field])
          ctx.addIssue({ code: 'custom', path: [field], message: 'Obrigatório para ligar o emissor nacional' });
      }
    }
    if (!v.enabled) return;
    for (const field of ['municipalRegistration', 'municipalityCode', 'serviceCode', 'serviceDescription'] as const) {
      if (!v[field]) ctx.addIssue({ code: 'custom', path: [field], message: 'Obrigatório para ligar a emissão' });
    }
  })
  .meta({ id: 'FiscalSettingsUpdateRequest' });
export type FiscalSettingsUpdateRequest = z.input<typeof FiscalSettingsUpdateRequestSchema>;

/*
 * Certificado A1 do CNPJ (0.15.0, ADR-0020; decisão F3). O administrador da rede envia o arquivo `.pfx` e a senha;
 * o sistema guarda os dois cifrados e nunca os devolve. Um certificado ativo por CNPJ: enviar outro encerra o
 * anterior. Rotas em `/fiscal/settings/:legalEntityId/certificate`, com `fiscal.settings.manage` (rede).
 */
export const FISCAL_CERTIFICATE_STATUSES = ['active', 'replaced', 'removed'] as const;
export const FiscalCertificateStatusSchema = z.enum(FISCAL_CERTIFICATE_STATUSES);
export type FiscalCertificateStatus = z.infer<typeof FiscalCertificateStatusSchema>;
export const FISCAL_CERTIFICATE_STATUS_LABELS: Record<FiscalCertificateStatus, string> = {
  active: 'Em uso',
  replaced: 'Substituído',
  removed: 'Removido',
};
/** Faltando este número de dias ou menos para vencer, a tela avisa. */
export const FISCAL_CERTIFICATE_EXPIRING_DAYS = 30;
/** Tamanho máximo do `.pfx` (um A1 tem poucos KB). */
export const FISCAL_CERTIFICATE_MAX_BYTES = 64 * 1024;

/** Metadados do certificado: nunca o arquivo nem a senha. */
export const FiscalCertificateSchema = z
  .object({
    id: UuidSchema,
    legalEntityId: UuidSchema,
    status: FiscalCertificateStatusSchema,
    /** CNPJ gravado no certificado (extensão ICP-Brasil), 14 dígitos. */
    cnpj: z.string(),
    /** Titular (CN) e emissora do certificado. */
    subjectName: z.string(),
    issuerName: z.string(),
    serialNumber: z.string(),
    /** SHA-256 do certificado, em hexadecimal. */
    fingerprint: z.string(),
    notBefore: IsoDateTimeSchema,
    notAfter: IsoDateTimeSchema,
    /** Dias inteiros até o vencimento, a partir de agora (negativo: vencido). */
    expiresInDays: z.number().int(),
    uploaded: PersonStampSchema,
    ended: PersonStampSchema.nullable(),
  })
  .meta({ id: 'FiscalCertificate' });
export type FiscalCertificate = z.infer<typeof FiscalCertificateSchema>;

/** `GET /fiscal/settings/:legalEntityId/certificate`: o certificado em uso (nulo sem certificado). */
export const FiscalCertificateStateSchema = z
  .object({ certificate: FiscalCertificateSchema.nullable() })
  .meta({ id: 'FiscalCertificateState' });
export type FiscalCertificateState = z.infer<typeof FiscalCertificateStateSchema>;

/**
 * `POST /fiscal/settings/:legalEntityId/certificate` (`Idempotency-Key`): o `.pfx` em Base64 e a senha. A senha não é
 * aparada (espaços contam). Recusas: `fiscal.certificate_invalid`, `fiscal.certificate_expired`,
 * `fiscal.certificate_without_cnpj` e `fiscal.certificate_cnpj_mismatch`.
 */
export const FiscalCertificateUploadRequestSchema = z
  .object({
    pfxBase64: z
      .string({ error: 'Selecione o arquivo do certificado' })
      .trim()
      .min(1, 'Selecione o arquivo do certificado')
      .max(Math.ceil(FISCAL_CERTIFICATE_MAX_BYTES / 3) * 4, 'O arquivo passa de 64 KB: não parece um certificado A1')
      .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Arquivo inválido'),
    password: z
      .string({ error: 'Informe a senha do certificado' })
      .min(1, 'Informe a senha do certificado')
      .max(128, 'Senha muito longa'),
  })
  .meta({ id: 'FiscalCertificateUploadRequest' });
export type FiscalCertificateUploadRequest = z.input<typeof FiscalCertificateUploadRequestSchema>;

/**
 * A venda aceita nota: confirmada, com total e quitada. A devolução parcial reduz o total e deixa a venda quitada pelo
 * saldo (`partially_refunded`); a nota substituta sai por esse saldo. A venda cancelada pode ter a mesma situação de
 * pagamento enquanto a devolução não sai, e não aceita nota.
 */
export const saleAcceptsFiscalDocument = (sale: {
  readonly status: string;
  readonly paymentStatus: string;
  readonly total: string;
}): boolean =>
  sale.status === 'confirmed' &&
  (sale.paymentStatus === 'paid' || sale.paymentStatus === 'partially_refunded') &&
  Number(sale.total) > 0;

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

/**
 * A nota autorizada que não bate mais com a venda (0.74.0). Nada é cancelado sozinho: quem cuida do fiscal decide se
 * cancela e emite outra.
 */
export const FISCAL_NOTE_REVIEWS = ['dose_reversed', 'application_changed', 'amount_changed'] as const;
export const FiscalNoteReviewSchema = z.enum(FISCAL_NOTE_REVIEWS);
export type FiscalNoteReview = z.infer<typeof FiscalNoteReviewSchema>;
export const FISCAL_NOTE_REVIEW_LABELS: Record<FiscalNoteReview, string> = {
  dose_reversed: 'A dose desta nota foi estornada',
  application_changed: 'A dose foi estornada e aplicada de novo depois da nota',
  amount_changed: 'O valor mudou depois da nota',
};

/** A dose de pacote de uma nota (0.74.0): a vacina e o dia da aplicação que vale hoje (nulo se foi estornada). */
export const FiscalNoteDoseSchema = z.object({
  entitlementId: UuidSchema,
  vaccine: z.string(),
  appliedOn: IsoDateSchema.nullable(),
});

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
    /** A dose de pacote da nota; nula na nota da venda (0.74.0). */
    dose: FiscalNoteDoseSchema.nullable().optional(),
    /** O que conferir na nota autorizada; nulo quando ela bate com a venda (0.74.0). */
    review: FiscalNoteReviewSchema.nullable().optional(),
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

/**
 * `POST /fiscal/documents` (`fiscal.write`): põe na fila a nota de uma venda paga sem nota válida ou, com
 * `entitlementId` (0.74.0), a de uma dose de pacote aplicada, na venda em que a nota do pacote sai por dose.
 */
export const FiscalDocumentCreateRequestSchema = z
  .object({ saleId: UuidSchema, entitlementId: UuidSchema.optional() })
  .meta({ id: 'FiscalDocumentCreateRequest' });
export type FiscalDocumentCreateRequest = z.input<typeof FiscalDocumentCreateRequestSchema>;

const FiscalNoteRefSchema = z.object({
  id: UuidSchema,
  status: FiscalDocumentStatusSchema,
  number: z.string().nullable(),
});

/**
 * `GET /fiscal/sales/:saleId/notes` (`fiscal.read` na unidade da venda, 0.74.0): as notas que a venda deveria ter e as
 * que tem. `note` nula: esta venda não tem nota própria (só pacote, com a nota por dose). `doses` só com a nota por dose:
 * as de pacote já aplicadas ou que já tiveram nota. `missing`: falta pôr na fila.
 */
export const FiscalSaleNotesSchema = z
  .object({
    sale: z.object({ id: UuidSchema, number: z.number().int().min(1).nullable() }),
    /** Nulo: a venda ainda não foi quitada. */
    timing: FiscalPackageNoteTimingSchema.nullable(),
    note: z
      .object({
        amount: MoneyValueSchema,
        document: FiscalNoteRefSchema.nullable(),
        review: FiscalNoteReviewSchema.nullable(),
        missing: z.boolean(),
      })
      .nullable(),
    doses: z.array(
      FiscalNoteDoseSchema.extend({
        amount: MoneyValueSchema,
        document: FiscalNoteRefSchema.nullable(),
        review: FiscalNoteReviewSchema.nullable(),
        missing: z.boolean(),
      }),
    ),
    /** Doses de pacote ainda sem aplicação: a nota sai quando forem aplicadas. */
    waitingDoses: z.number().int().min(0),
  })
  .meta({ id: 'FiscalSaleNotes' });
export type FiscalSaleNotes = z.infer<typeof FiscalSaleNotesSchema>;

/** Código da justificativa do cancelamento no padrão nacional (cMotivo do evento 101101). */
export const FISCAL_CANCEL_REASON_CODES = ['1', '2', '9'] as const;
export const FiscalCancelReasonCodeSchema = z.enum(FISCAL_CANCEL_REASON_CODES, { error: 'Selecione o motivo' });
export type FiscalCancelReasonCode = z.infer<typeof FiscalCancelReasonCodeSchema>;
export const FISCAL_CANCEL_REASON_LABELS: Record<FiscalCancelReasonCode, string> = {
  '1': 'Erro na emissão',
  '2': 'Serviço não prestado',
  '9': 'Outros',
};

/**
 * `POST /fiscal/documents/:id/cancel` (`fiscal.write`): motivo de 15 a 255 caracteres (padrão nacional) e, desde a
 * C-21c, o código da justificativa (`9`, "Outros", quando ausente). O emissor nacional pode recusar
 * (`fiscal.cancel_rejected`, com o código e a mensagem da Sefin no `detail`), por exemplo fora do prazo do município.
 */
export const FiscalDocumentCancelRequestSchema = z
  .object({ reason: cleanText(15, 255), reasonCode: FiscalCancelReasonCodeSchema.default('9') })
  .meta({ id: 'FiscalDocumentCancelRequest' });
export type FiscalDocumentCancelRequest = z.input<typeof FiscalDocumentCancelRequestSchema>;

/** `POST /fiscal/documents/:id/retry` (`fiscal.write`): a rejeitada volta para a fila. */
export const FiscalDocumentRetryRequestSchema = z
  .object({ version: VersionSchema.optional(), channelReviewed: z.literal(true).optional() })
  .meta({
    id: 'FiscalDocumentRetryRequest',
  });
export type FiscalDocumentRetryRequest = z.input<typeof FiscalDocumentRetryRequestSchema>;
