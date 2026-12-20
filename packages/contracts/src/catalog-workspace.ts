import { z } from 'zod';
import { AuditActionSchema, AuditEntityTypeSchema } from './audit.js';
import { OfficialRecordStatusSchema, ProfessionalRegistrySchema } from './applications.js';
import {
  AnvisaRegistrationValueSchema,
  GtinValueSchema,
  ImmunizerTypeSchema,
  VaccineCardGroupSchema,
  VaccineProductSchema,
  VaccineRouteSchema,
  VaccineSchema,
} from './catalog.js';
import { CATALOG_MATCH_FIELDS } from './catalog-search.js';
import {
  ActiveStatusSchema,
  cleanMultilineText,
  cleanText,
  CursorQuerySchema,
  INVALID_TEXT_MESSAGE,
  isCleanLine,
  IsoDateTimeSchema,
  nullableFormField,
  pageOf,
  PersonStampSchema,
  ReasonStampSchema,
  searchText,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { MoneyValueSchema, UnitPriceValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';
import { StockExpiryBandSchema } from './stock-center.js';

/*
 * Catálogo de vacinas: lista, indicadores, ficha, comparação e informação clínica (ADR-0060, contratos 0.79.0).
 *
 * As rotas `/vaccines`, `/vaccine-products` e `/consumables` continuam iguais. Estas são leituras que juntam o catálogo
 * da rede com o estoque, os preços e os envios, e os cadastros novos da ficha.
 *
 * - Todas as doses são DOSES, nunca frascos ou caixas.
 * - O preço é da VACINA, na unidade ou na rede. Ele não muda de uma apresentação para outra.
 * - Cada fonte diz como está: `ok`, `unavailable` (falhou agora) ou `restricted` (a pessoa não pode ver). Nenhum dos
 *   dois vira zero.
 */

// ---------------------------------------------------------------- modos e fontes

/** `attendance`: só o que se mostra ao cliente. `management`: pede `stock.read` e traz as pendências do cadastro. */
export const CATALOG_MODES = ['attendance', 'management'] as const;
export const CatalogModeSchema = z.enum(CATALOG_MODES, { error: 'Use Atendimento ou Gestão' });
export type CatalogMode = z.infer<typeof CatalogModeSchema>;
export const CATALOG_MODE_LABELS: Record<CatalogMode, string> = {
  attendance: 'Atendimento',
  management: 'Gestão',
};

export const CATALOG_SOURCES = ['stock', 'prices', 'deliveries'] as const;
export type CatalogSource = (typeof CATALOG_SOURCES)[number];
export const CATALOG_SOURCE_LABELS: Record<CatalogSource, string> = {
  stock: 'Estoque',
  prices: 'Preços',
  deliveries: 'Envios ao DataSUS',
};
export const CatalogSourceStateSchema = z.enum(['ok', 'unavailable', 'restricted']);
export type CatalogSourceState = z.infer<typeof CatalogSourceStateSchema>;
export const CatalogSourcesSchema = z
  .object({
    stock: CatalogSourceStateSchema,
    prices: CatalogSourceStateSchema,
    deliveries: CatalogSourceStateSchema,
  })
  .meta({ id: 'CatalogSources' });
export type CatalogSources = z.infer<typeof CatalogSourcesSchema>;

// ---------------------------------------------------------------- pendências

/** O que falta no cadastro, pelas regras que o CRM já cobra (ADR-0060 §2.7). */
export const CATALOG_REGISTRATION_ISSUES = ['no_presentation', 'presentations_inactive', 'ncm_missing'] as const;
export type CatalogRegistrationIssueCode = (typeof CATALOG_REGISTRATION_ISSUES)[number];
/** O que falta ou falhou para o envio ao DataSUS. Código preenchido não prova envio aceito. */
export const CATALOG_INTEGRATION_ISSUES = ['sipni_missing', 'manufacturer_missing', 'delivery_failed'] as const;
export type CatalogIntegrationIssueCode = (typeof CATALOG_INTEGRATION_ISSUES)[number];
export const CATALOG_ISSUE_LABELS: Record<CatalogRegistrationIssueCode | CatalogIntegrationIssueCode, string> = {
  no_presentation: 'Nenhuma apresentação cadastrada',
  presentations_inactive: 'Todas as apresentações estão desativadas',
  ncm_missing: 'Falta o NCM',
  sipni_missing: 'Falta o código do SI-PNI',
  manufacturer_missing: 'Falta o fabricante na RNDS',
  delivery_failed: 'Há envio com erro',
};
const issueOf = <T extends readonly [string, ...string[]]>(codes: T) =>
  z.object({
    code: z.enum(codes),
    /** A apresentação afetada; nula quando a pendência é da vacina. */
    productId: UuidSchema.nullable(),
    productName: z.string().nullable(),
    /** Envios com erro; nulo nas pendências de cadastro. */
    count: z.number().int().min(1).nullable(),
  });
export const CatalogRegistrationIssueSchema = issueOf(CATALOG_REGISTRATION_ISSUES).meta({
  id: 'CatalogRegistrationIssue',
});
export type CatalogRegistrationIssue = z.infer<typeof CatalogRegistrationIssueSchema>;
export const CatalogIntegrationIssueSchema = issueOf(CATALOG_INTEGRATION_ISSUES).meta({
  id: 'CatalogIntegrationIssue',
});
export type CatalogIntegrationIssue = z.infer<typeof CatalogIntegrationIssueSchema>;

// ---------------------------------------------------------------- saldo e preço numa linha

/** `none` é zero conferido; `unavailable` e `restricted` nunca viram zero. */
export const CatalogAvailabilitySchema = z
  .object({
    state: z.enum(['available', 'none', 'unavailable', 'restricted']),
    /** Doses liberadas na unidade; nulo sem a leitura do estoque. */
    doses: z.number().int().min(0).nullable(),
    /** Doses do saldo inicial ainda sem apresentação: existem, mas não podem ser usadas. Só na vacina. */
    pendingDoses: z.number().int().min(0).nullable(),
  })
  .meta({ id: 'CatalogAvailability' });
export type CatalogAvailability = z.infer<typeof CatalogAvailabilitySchema>;

export const CatalogUnitDosesSchema = z
  .object({ unitId: UuidSchema, unitName: z.string(), doses: z.number().int().min(1) })
  .meta({ id: 'CatalogUnitDoses' });
export type CatalogUnitDoses = z.infer<typeof CatalogUnitDosesSchema>;

/** O preço vigente da VACINA na unidade (ou no contrato escolhido). */
export const CatalogPriceSchema = z
  .object({
    state: z.enum(['set', 'missing', 'unavailable', 'restricted']),
    amount: MoneyValueSchema.nullable(),
    source: z.enum(['unit', 'network', 'contract']).nullable(),
    validFrom: IsoDateTimeSchema.nullable(),
  })
  .meta({ id: 'CatalogPrice' });
export type CatalogPrice = z.infer<typeof CatalogPriceSchema>;
export const CATALOG_PRICE_SOURCE_LABELS = {
  unit: 'Preço da unidade',
  network: 'Preço da rede',
  contract: 'Preço do contrato',
} as const;

const CatalogMatchSchema = z.object({ field: z.enum(CATALOG_MATCH_FIELDS), text: z.string() }).nullable();

// ---------------------------------------------------------------- linhas

export const CatalogProductBriefSchema = z
  .object({
    id: UuidSchema,
    tradeName: z.string(),
    manufacturer: z.string(),
    dosesPerVial: z.number().int().min(1),
    vialsPerPack: z.number().int().min(1),
    /** Endereço da foto na própria API, versionado; nulo sem foto. */
    imageUrl: z.string().nullable(),
    availability: CatalogAvailabilitySchema,
  })
  .meta({ id: 'CatalogProductBrief' });
export type CatalogProductBrief = z.infer<typeof CatalogProductBriefSchema>;

const rowShape = {
  availability: CatalogAvailabilitySchema,
  /** Outras unidades da pessoa com doses liberadas. */
  elsewhere: z.array(CatalogUnitDosesSchema),
  price: CatalogPriceSchema,
  /** Por que apareceu na busca; nulo sem busca. */
  match: CatalogMatchSchema,
  /** Só na Gestão; nulo no Atendimento. */
  management: z
    .object({
      /** De onde sai o código do SI-PNI: da vacina, das apresentações, de parte delas ou de lugar nenhum. */
      sipni: z.enum(['vaccine', 'products', 'partial', 'missing']),
      registrationIssues: z.array(CatalogRegistrationIssueSchema),
      integrationIssues: z.array(CatalogIntegrationIssueSchema),
    })
    .nullable(),
};

export const CatalogVaccineRowSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    abbreviation: z.string().nullable(),
    route: VaccineRouteSchema,
    immunizerType: ImmunizerTypeSchema.nullable(),
    alsoCovers: z.array(VaccineCardGroupSchema),
    status: ActiveStatusSchema,
    version: z.number().int().min(1),
    activeProducts: z.number().int().min(0),
    /** Nulo no Atendimento. */
    inactiveProducts: z.number().int().min(0).nullable(),
    /** As primeiras apresentações ativas (até `CATALOG_ROW_PRODUCTS`); a ficha traz todas. */
    products: z.array(CatalogProductBriefSchema),
    ...rowShape,
  })
  .meta({ id: 'CatalogVaccineRow' });
export type CatalogVaccineRow = z.infer<typeof CatalogVaccineRowSchema>;
export const CATALOG_ROW_PRODUCTS = 4;

export const CatalogProductRowSchema = z
  .object({
    id: UuidSchema,
    tradeName: z.string(),
    manufacturer: z.string(),
    anvisaRegistration: AnvisaRegistrationValueSchema,
    gtin: GtinValueSchema.nullable(),
    dosesPerVial: z.number().int().min(1),
    vialsPerPack: z.number().int().min(1),
    imageUrl: z.string().nullable(),
    hasLeaflet: z.boolean(),
    status: ActiveStatusSchema,
    version: z.number().int().min(1),
    vaccine: z.object({
      id: UuidSchema,
      name: z.string(),
      abbreviation: z.string().nullable(),
      route: VaccineRouteSchema,
      immunizerType: ImmunizerTypeSchema.nullable(),
      status: ActiveStatusSchema,
    }),
    ...rowShape,
  })
  .meta({ id: 'CatalogProductRow' });
export type CatalogProductRow = z.infer<typeof CatalogProductRowSchema>;

// ---------------------------------------------------------------- consulta

export const CATALOG_ORDERS = [
  'relevance',
  'name',
  'name_desc',
  'doses_desc',
  'price_asc',
  'price_desc',
  'updated_desc',
] as const;
export const CatalogOrderSchema = z.enum(CATALOG_ORDERS, { error: 'Selecione a ordem' });
export type CatalogOrder = z.infer<typeof CatalogOrderSchema>;
export const CATALOG_ORDER_LABELS: Record<CatalogOrder, string> = {
  relevance: 'Mais relevantes',
  name: 'Nome, de A a Z',
  name_desc: 'Nome, de Z a A',
  doses_desc: 'Mais doses disponíveis',
  price_asc: 'Menor preço',
  price_desc: 'Maior preço',
  updated_desc: 'Alteradas por último',
};

export const CATALOG_PRESENTATION_FILTERS = ['with', 'without', 'none', 'inactive'] as const;
export const CATALOG_STOCK_FILTERS = ['available', 'none', 'elsewhere'] as const;
export const CATALOG_PRICE_FILTERS = ['set', 'missing'] as const;
export const CATALOG_INTEGRATION_FILTERS = ['any', ...CATALOG_INTEGRATION_ISSUES] as const;
export const CATALOG_REGISTRATION_FILTERS = ['any', ...CATALOG_REGISTRATION_ISSUES] as const;
export const CATALOG_PRESENTATION_FILTER_LABELS = {
  with: 'Com apresentação ativa',
  without: 'Sem apresentação ativa',
  none: 'Nenhuma cadastrada',
  inactive: 'Todas desativadas',
} as const;
export const CATALOG_STOCK_FILTER_LABELS = {
  available: 'Com doses disponíveis',
  none: 'Sem doses disponíveis',
  elsewhere: 'Só em outra unidade',
} as const;
export const CATALOG_PRICE_FILTER_LABELS = { set: 'Com preço definido', missing: 'Sem preço definido' } as const;

const listShape = {
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  mode: CatalogModeSchema.default('attendance'),
  q: searchText(100).optional(),
  /** Só na Gestão; o Atendimento mostra as ativas. */
  status: z.enum(['active', 'inactive', 'all'], { error: 'Selecione a situação' }).default('active'),
  route: VaccineRouteSchema.optional(),
  /** Nome do fabricante como está no cadastro. */
  manufacturer: searchText(120).optional(),
  immunizerType: z.enum([...ImmunizerTypeSchema.options, 'unset']).optional(),
  presentation: z.enum(CATALOG_PRESENTATION_FILTERS).optional(),
  stock: z.enum(CATALOG_STOCK_FILTERS).optional(),
  price: z.enum(CATALOG_PRICE_FILTERS).optional(),
  /** O preço e o filtro de preço passam a ser os deste contrato (`companies.read`). */
  contractId: z.uuid({ error: 'Selecione o contrato' }).optional(),
  integration: z.enum(CATALOG_INTEGRATION_FILTERS).optional(),
  registration: z.enum(CATALOG_REGISTRATION_FILTERS).optional(),
  order: CatalogOrderSchema.optional(),
};
const managementOnly = (
  v: { mode: CatalogMode; status: string; presentation?: unknown; integration?: unknown; registration?: unknown },
  ctx: z.RefinementCtx,
) => {
  if (v.mode === 'management') return;
  for (const path of ['integration', 'registration'] as const)
    if (v[path] !== undefined) ctx.addIssue({ code: 'custom', path: [path], message: 'Este filtro é da Gestão' });
  if (v.presentation === 'none' || v.presentation === 'inactive')
    ctx.addIssue({ code: 'custom', path: ['presentation'], message: 'Este filtro é da Gestão' });
  if (v.status !== 'active')
    ctx.addIssue({ code: 'custom', path: ['status'], message: 'O Atendimento mostra só os cadastros ativos' });
};
export const CatalogListQuerySchema = CursorQuerySchema.extend(listShape).superRefine(managementOnly);
export type CatalogListQuery = z.input<typeof CatalogListQuerySchema>;
export type CatalogListQueryParsed = z.output<typeof CatalogListQuerySchema>;

const pageExtras = {
  /** O total da lista filtrada; nulo quando um filtro depende de uma fonte que não respondeu. */
  total: z.number().int().min(0).nullable(),
  sources: CatalogSourcesSchema,
  /** As fontes que faltaram para aplicar os filtros escolhidos. */
  blockedBy: z.array(z.enum(CATALOG_SOURCES)),
  /** Os fabricantes do conjunto autorizado, para o filtro. */
  manufacturers: z.array(z.string()),
};
export const CatalogVaccinePageSchema = pageOf(CatalogVaccineRowSchema)
  .extend(pageExtras)
  .meta({ id: 'CatalogVaccinePage' });
export type CatalogVaccinePage = z.infer<typeof CatalogVaccinePageSchema>;
export const CatalogProductPageSchema = pageOf(CatalogProductRowSchema)
  .extend(pageExtras)
  .meta({ id: 'CatalogProductPage' });
export type CatalogProductPage = z.infer<typeof CatalogProductPageSchema>;

// ---------------------------------------------------------------- indicadores

export const CatalogIndicatorsQuerySchema = z.object({
  unitId: listShape.unitId,
  status: listShape.status,
  contractId: listShape.contractId,
});
export type CatalogIndicatorsQuery = z.input<typeof CatalogIndicatorsQuerySchema>;
export type CatalogIndicatorsQueryParsed = z.output<typeof CatalogIndicatorsQuerySchema>;

const count = z.number().int().min(0);
/**
 * Os seis indicadores (ADR-0060 §2.7), contados em vacinas distintas. Podem se sobrepor: não some. Nulo = a fonte não
 * respondeu ou a pessoa não pode ver (veja `sources`).
 */
export const CatalogIndicatorsSchema = z
  .object({
    unitId: UuidSchema,
    status: z.enum(['active', 'inactive', 'all']),
    sources: CatalogSourcesSchema,
    /** `total` = as da situação escolhida (o tamanho da lista); `active` e `inactive` são sempre da rede toda. */
    registered: z.object({ total: count, active: count, inactive: count }),
    inStock: count.nullable(),
    withoutActivePresentation: z.object({ total: count, none: count, inactive: count }),
    integration: z.object({
      total: count.nullable(),
      sipniMissing: count,
      manufacturerMissing: count,
      deliveryFailed: count.nullable(),
    }),
    withoutPrice: count.nullable(),
    incomplete: z.object({ total: count, withoutPresentation: count, ncmMissing: count }),
    checkedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'CatalogIndicators' });
export type CatalogIndicators = z.infer<typeof CatalogIndicatorsSchema>;

// ---------------------------------------------------------------- ficha: geral

export const CatalogContextQuerySchema = z.object({
  unitId: listShape.unitId,
  mode: listShape.mode,
});
export type CatalogContextQuery = z.input<typeof CatalogContextQuerySchema>;
export type CatalogContextQueryParsed = z.output<typeof CatalogContextQuerySchema>;

/** Nomes alternativos: revisáveis e separados do nome oficial (ADR-0060 §2.8). */
export const CATALOG_ALIAS_KINDS = ['popular', 'commercial', 'technical', 'abbreviation'] as const;
export const CatalogAliasKindSchema = z.enum(CATALOG_ALIAS_KINDS, { error: 'Selecione o tipo de nome' });
export type CatalogAliasKind = z.infer<typeof CatalogAliasKindSchema>;
export const CATALOG_ALIAS_KIND_LABELS: Record<CatalogAliasKind, string> = {
  popular: 'Nome popular',
  commercial: 'Nome comercial',
  technical: 'Nome técnico',
  abbreviation: 'Sigla',
};
export const CATALOG_ALIASES_MAX = 20;
export const CatalogAliasSchema = z
  .object({
    alias: z.string(),
    kind: CatalogAliasKindSchema,
    /** Quem cadastrou e quando; nulo no Atendimento. */
    created: PersonStampSchema.nullable(),
  })
  .meta({ id: 'CatalogAlias' });
export type CatalogAlias = z.infer<typeof CatalogAliasSchema>;
export const CatalogAliasesUpdateRequestSchema = z
  .object({
    /** A versão da vacina: a lista inteira é trocada de uma vez. */
    version: VersionSchema,
    aliases: z
      .array(z.object({ alias: cleanText(2, 60), kind: CatalogAliasKindSchema }))
      .max(CATALOG_ALIASES_MAX, `Use no máximo ${CATALOG_ALIASES_MAX} nomes`),
  })
  .meta({ id: 'CatalogAliasesUpdateRequest' });
export type CatalogAliasesUpdateRequest = z.input<typeof CatalogAliasesUpdateRequestSchema>;

// foto e bula

/**
 * O que a pessoa viu antes de trocar ou tirar: o `updated.at` da foto ou o `verified.at` da bula, e ausente quando não
 * havia nenhuma. Diferente do que está gravado, a API recusa com `resource.version_conflict`.
 */
const SeenSchema = IsoDateTimeSchema;
export const CatalogSeenQuerySchema = z.object({ seen: SeenSchema });
export type CatalogSeenQuery = z.input<typeof CatalogSeenQuerySchema>;

export const CATALOG_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const CATALOG_IMAGE_MAX_BYTES = 500 * 1024;
export const CATALOG_IMAGE_MIN_SIDE = 64;
export const CATALOG_IMAGE_MAX_SIDE = 4096;
/** De onde vem a autorização de uso da foto. */
export const CATALOG_IMAGE_RIGHTS = ['manufacturer', 'own', 'licensed'] as const;
export const CatalogImageRightsSchema = z.enum(CATALOG_IMAGE_RIGHTS, { error: 'Informe a autorização de uso' });
export type CatalogImageRights = z.infer<typeof CatalogImageRightsSchema>;
export const CATALOG_IMAGE_RIGHTS_LABELS: Record<CatalogImageRights, string> = {
  manufacturer: 'Material do fabricante, com autorização',
  own: 'Foto feita pela clínica',
  licensed: 'Imagem com licença de uso',
};
export const CatalogImageQuerySchema = z.object({ rights: CatalogImageRightsSchema, seen: SeenSchema.optional() });
export type CatalogImageQuery = z.input<typeof CatalogImageQuerySchema>;
export const CatalogImageSchema = z
  .object({ url: z.string(), rights: CatalogImageRightsSchema, updated: PersonStampSchema })
  .meta({ id: 'CatalogImage' });
export type CatalogImage = z.infer<typeof CatalogImageSchema>;
/** O resumo da foto que vem em `url`: só com ele, e igual ao da foto atual, a resposta fica no cache do navegador. */
export const CatalogImageFileQuerySchema = z.object({ v: searchText(64).optional() });
export type CatalogImageFileQuery = z.input<typeof CatalogImageFileQuerySchema>;

/** Link https, sem usuário e senha no endereço e sem caractere invisível. */
export const HttpsLinkSchema = z
  .string()
  .trim()
  .max(500, 'Use no máximo 500 caracteres')
  .regex(
    /^https:\/\/(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+(?::\d{2,5})?(?:[/?#]\S*)?$/i,
    'Informe um link que comece com https://',
  )
  .refine(isCleanLine, INVALID_TEXT_MESSAGE);
/** A data de um documento. A API também recusa a data que ainda não chegou. */
export const CatalogDocumentDateSchema = IsoDateSchema.refine((v) => v >= '1900-01-01', 'Confira o ano da data');
export const CatalogLeafletSchema = z
  .object({
    url: z.string(),
    /** Versão ou identificação do documento. */
    edition: z.string().nullable(),
    documentDate: IsoDateSchema.nullable(),
    /** Quem abriu o link e conferiu. */
    verified: PersonStampSchema,
  })
  .meta({ id: 'CatalogLeaflet' });
export type CatalogLeaflet = z.infer<typeof CatalogLeafletSchema>;
export const CatalogLeafletRequestSchema = z
  .object({
    url: HttpsLinkSchema,
    edition: nullableFormField(cleanText(1, 60)).default(null),
    documentDate: nullableFormField(CatalogDocumentDateSchema).default(null),
    /** O `verified.at` da bula que estava na tela; nulo quando não havia. */
    seen: SeenSchema.nullable().default(null),
    confirmed: z.literal(true, { error: 'Abra o link e confirme que é a bula desta apresentação' }),
  })
  .meta({ id: 'CatalogLeafletRequest' });
export type CatalogLeafletRequest = z.input<typeof CatalogLeafletRequestSchema>;

export const CatalogProductCardSchema = z
  .object({
    id: UuidSchema,
    tradeName: z.string(),
    manufacturer: z.string(),
    anvisaRegistration: AnvisaRegistrationValueSchema,
    gtin: GtinValueSchema.nullable(),
    dosesPerVial: z.number().int().min(1),
    vialsPerPack: z.number().int().min(1),
    openVialHours: z.number().int().min(1).nullable(),
    storageMinC: z.number(),
    storageMaxC: z.number(),
    status: ActiveStatusSchema,
    image: CatalogImageSchema.nullable(),
    leaflet: CatalogLeafletSchema.nullable(),
    availability: CatalogAvailabilitySchema,
    elsewhere: z.array(CatalogUnitDosesSchema),
    /** O cadastro completo, para editar; nulo no Atendimento. */
    record: VaccineProductSchema.nullable(),
  })
  .meta({ id: 'CatalogProductCard' });
export type CatalogProductCard = z.infer<typeof CatalogProductCardSchema>;

/** A ficha da vacina: o topo e a aba Geral. As outras abas são carregadas quando abertas. */
export const CatalogVaccineDetailSchema = z
  .object({
    unitId: UuidSchema,
    unitName: z.string(),
    mode: CatalogModeSchema,
    sources: CatalogSourcesSchema,
    row: CatalogVaccineRowSchema,
    cardGroup: VaccineCardGroupSchema.nullable(),
    aliases: z.array(CatalogAliasSchema),
    products: z.array(CatalogProductCardSchema),
    /** O cadastro completo, para editar; nulo no Atendimento. */
    record: VaccineSchema.nullable(),
  })
  .meta({ id: 'CatalogVaccineDetail' });
export type CatalogVaccineDetail = z.infer<typeof CatalogVaccineDetailSchema>;

// ---------------------------------------------------------------- ficha: clínica

export const CATALOG_CLINICAL_STATUSES = ['draft', 'in_review', 'published', 'superseded', 'discarded'] as const;
export const CatalogClinicalStatusSchema = z.enum(CATALOG_CLINICAL_STATUSES);
export type CatalogClinicalStatus = z.infer<typeof CatalogClinicalStatusSchema>;
export const CATALOG_CLINICAL_STATUS_LABELS: Record<CatalogClinicalStatus, string> = {
  draft: 'Rascunho',
  in_review: 'Aguardando o responsável técnico',
  published: 'Publicada',
  superseded: 'Substituída',
  discarded: 'Descartada',
};
export const CATALOG_CLINICAL_FIELDS = [
  'indications',
  'ageRange',
  'doses',
  'intervals',
  'administration',
  'precautions',
] as const;
export type CatalogClinicalField = (typeof CATALOG_CLINICAL_FIELDS)[number];
export const CATALOG_CLINICAL_FIELD_LABELS: Record<CatalogClinicalField, string> = {
  indications: 'Indicações',
  ageRange: 'Faixa etária',
  doses: 'Doses',
  intervals: 'Intervalos',
  administration: 'Via e modo de aplicação',
  precautions: 'Contraindicações e precauções',
};
const clinicalText = (max: number) => nullableFormField(cleanMultilineText(1, max)).default(null);
const clinicalInputShape = {
  indications: clinicalText(2000),
  ageRange: clinicalText(500),
  doses: clinicalText(1000),
  intervals: clinicalText(1000),
  administration: clinicalText(1000),
  precautions: clinicalText(2000),
};
const clinicalValueShape = {
  indications: z.string().nullable(),
  ageRange: z.string().nullable(),
  doses: z.string().nullable(),
  intervals: z.string().nullable(),
  administration: z.string().nullable(),
  precautions: z.string().nullable(),
};
export const CatalogClinicalSheetSchema = z
  .object({
    id: UuidSchema,
    vaccineId: UuidSchema,
    /** Nulo = vale para todas as apresentações que não têm ficha própria. */
    productId: UuidSchema.nullable(),
    productName: z.string().nullable(),
    revision: z.number().int().min(1),
    status: CatalogClinicalStatusSchema,
    content: z.object(clinicalValueShape),
    source: z.object({
      title: z.string().nullable(),
      edition: z.string().nullable(),
      date: IsoDateSchema.nullable(),
      url: z.string().nullable(),
    }),
    version: z.number().int().min(1),
    created: PersonStampSchema,
    updated: PersonStampSchema,
    submitted: PersonStampSchema.nullable(),
    /** O responsável técnico e o registro dele no dia da publicação. */
    published: PersonStampSchema.extend({ registry: ProfessionalRegistrySchema }).nullable(),
    returned: ReasonStampSchema.nullable(),
  })
  .meta({ id: 'CatalogClinicalSheet' });
export type CatalogClinicalSheet = z.infer<typeof CatalogClinicalSheetSchema>;
export const CatalogClinicalSchema = z
  .object({
    /** A publicada da vacina e a de cada apresentação que tem a sua. */
    published: z.array(CatalogClinicalSheetSchema),
    /** Rascunhos e em revisão; nulo para quem não escreve nem publica, e no Atendimento. */
    open: z.array(CatalogClinicalSheetSchema).nullable(),
    /** Substituídas, da mais nova para a mais antiga; nulo como `open`. */
    previous: z.array(CatalogClinicalSheetSchema).nullable(),
  })
  .meta({ id: 'CatalogClinical' });
export type CatalogClinical = z.infer<typeof CatalogClinicalSchema>;

const clinicalSourceInput = {
  sourceTitle: nullableFormField(cleanText(3, 200)).default(null),
  sourceEdition: nullableFormField(cleanText(1, 60)).default(null),
  sourceDate: nullableFormField(CatalogDocumentDateSchema).default(null),
  sourceUrl: nullableFormField(HttpsLinkSchema).default(null),
};
export const CatalogClinicalCreateRequestSchema = z
  .object({ productId: UuidSchema.nullable().default(null), ...clinicalInputShape, ...clinicalSourceInput })
  .meta({ id: 'CatalogClinicalCreateRequest' });
export type CatalogClinicalCreateRequest = z.input<typeof CatalogClinicalCreateRequestSchema>;
export const CatalogClinicalUpdateRequestSchema = z
  .object({ version: VersionSchema, ...clinicalInputShape, ...clinicalSourceInput })
  .meta({ id: 'CatalogClinicalUpdateRequest' });
export type CatalogClinicalUpdateRequest = z.input<typeof CatalogClinicalUpdateRequestSchema>;
export const CatalogClinicalReturnRequestSchema = z
  .object({ version: VersionSchema, reason: cleanText(3, 300) })
  .meta({ id: 'CatalogClinicalReturnRequest' });
export type CatalogClinicalReturnRequest = z.input<typeof CatalogClinicalReturnRequestSchema>;

/** O que falta para a ficha ir à revisão: algum conteúdo, a fonte e a data dela. */
export function clinicalSheetGaps(input: {
  content: Record<CatalogClinicalField, string | null>;
  sourceTitle: string | null;
  sourceDate: string | null;
}): ('content' | 'sourceTitle' | 'sourceDate')[] {
  return [
    ...(CATALOG_CLINICAL_FIELDS.some((f) => input.content[f]) ? [] : (['content'] as const)),
    ...(input.sourceTitle ? [] : (['sourceTitle'] as const)),
    ...(input.sourceDate ? [] : (['sourceDate'] as const)),
  ];
}

// ---------------------------------------------------------------- ficha: estoque

const dosesShape = {
  physical: count,
  reserved: count,
  blocked: count,
  expired: count,
  available: count,
};
export const CatalogStockLotSchema = z
  .object({
    lotId: UuidSchema,
    lotNumber: z.string(),
    expiresOn: IsoDateSchema,
    band: StockExpiryBandSchema,
    recalled: z.boolean(),
    ...dosesShape,
  })
  .meta({ id: 'CatalogStockLot' });
export type CatalogStockLot = z.infer<typeof CatalogStockLotSchema>;
export const CatalogStockSchema = z
  .object({
    units: z.array(
      z.object({
        unitId: UuidSchema,
        unitName: z.string(),
        /** Doses do saldo inicial sem apresentação: no físico, fora do disponível. */
        pendingDoses: count,
        ...dosesShape,
        products: z.array(
          z.object({
            productId: UuidSchema,
            tradeName: z.string(),
            manufacturer: z.string(),
            status: ActiveStatusSchema,
            dosesPerVial: z.number().int().min(1),
            ...dosesShape,
            /** Do que vence antes para o que vence depois; nulo sem `stock.read` na unidade ou no Atendimento. */
            lots: z.array(CatalogStockLotSchema).nullable(),
          }),
        ),
      }),
    ),
    checkedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'CatalogStock' });
export type CatalogStock = z.infer<typeof CatalogStockSchema>;

// ---------------------------------------------------------------- ficha: comercial

export const CatalogCommercialSchema = z
  .object({
    prices: z.array(
      z.object({
        unitId: UuidSchema,
        unitName: z.string(),
        price: CatalogPriceSchema,
        /** O preço da unidade é mais antigo que o último da rede. */
        olderThanNetwork: z.boolean(),
        /** Preços com início no futuro, na unidade ou na rede. */
        scheduled: z.array(
          z.object({ amount: MoneyValueSchema, source: z.enum(['unit', 'network']), validFrom: IsoDateTimeSchema }),
        ),
        /** Só na Gestão, com `stock.costs.read` na unidade. A média é a do CNPJ (ADR-0053). */
        cost: z
          .object({
            perDose: UnitPriceValueSchema.nullable(),
            /** Doses do saldo sem custo conhecido: ficam fora da média. */
            uncostedDoses: count,
            /** Margem bruta sobre o preço, em %, com uma casa; nula sem preço ou sem custo. */
            grossMarginPercent: z.number().nullable(),
          })
          .nullable(),
      }),
    ),
    /** Como está cada parte: a que falhou volta nula, e as outras seguem. */
    sources: z.object({
      costs: CatalogSourceStateSchema,
      packages: CatalogSourceStateSchema,
      contracts: CatalogSourceStateSchema,
    }),
    /** Pacotes ativos com a vacina; nulo sem `packages.read`. */
    packages: z.array(z.object({ id: UuidSchema, name: z.string(), doses: z.number().int().min(1) })).nullable(),
    /** Contratos em vigor com preço para a vacina; nulo sem `companies.read` e no Atendimento. */
    contracts: z
      .array(
        z.object({
          id: UuidSchema,
          number: z.number().int(),
          companyName: z.string(),
          unitName: z.string(),
          amount: MoneyValueSchema,
          endsOn: IsoDateSchema.nullable(),
        }),
      )
      .nullable(),
  })
  .meta({ id: 'CatalogCommercial' });
export type CatalogCommercial = z.infer<typeof CatalogCommercialSchema>;

// ---------------------------------------------------------------- ficha: integrações

const CodedSchema = z.object({ code: z.string(), name: z.string().nullable() });
export const CatalogIntegrationsSchema = z
  .object({
    sipni: CodedSchema.nullable(),
    cardGroup: VaccineCardGroupSchema.nullable(),
    alsoCovers: z.array(VaccineCardGroupSchema),
    products: z.array(
      z.object({
        id: UuidSchema,
        tradeName: z.string(),
        status: ActiveStatusSchema,
        /** O código que vale no envio: o da apresentação ou, sem ele, o da vacina. */
        sipni: CodedSchema.extend({ inherited: z.boolean() }).nullable(),
        manufacturer: CodedSchema.nullable(),
      }),
    ),
    issues: z.array(CatalogIntegrationIssueSchema),
    /**
     * Os envios das doses aplicadas nas unidades da pessoa, só em números e sem paciente. Nulo sem
     * `applications.read` ou quando a leitura falhou (veja `sources`).
     */
    deliveries: z
      .object({
        counts: z.record(OfficialRecordStatusSchema, count),
        lastConfirmedAt: IsoDateTimeSchema.nullable(),
        lastError: z.object({ at: IsoDateTimeSchema, code: z.string().nullable() }).nullable(),
      })
      .nullable(),
    sources: CatalogSourcesSchema,
  })
  .meta({ id: 'CatalogIntegrations' });
export type CatalogIntegrations = z.infer<typeof CatalogIntegrationsSchema>;

// ---------------------------------------------------------------- ficha: histórico

export const CatalogHistoryQuerySchema = CursorQuerySchema;
export type CatalogHistoryQuery = z.input<typeof CatalogHistoryQuerySchema>;
const HistoryValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).nullable();
export const CatalogHistoryEntrySchema = z
  .object({
    id: UuidSchema,
    occurredAt: IsoDateTimeSchema,
    action: AuditActionSchema,
    entityType: AuditEntityTypeSchema,
    entityLabel: z.string().nullable(),
    /** Nulo = o sistema. */
    actorName: z.string().nullable(),
    unitName: z.string().nullable(),
    changes: z.array(z.object({ field: z.string(), before: HistoryValueSchema, after: HistoryValueSchema })),
  })
  .meta({ id: 'CatalogHistoryEntry' });
export type CatalogHistoryEntry = z.infer<typeof CatalogHistoryEntrySchema>;
export const CatalogHistoryPageSchema = pageOf(CatalogHistoryEntrySchema).meta({ id: 'CatalogHistoryPage' });
export type CatalogHistoryPage = z.infer<typeof CatalogHistoryPageSchema>;

// ---------------------------------------------------------------- comparação

export const CATALOG_COMPARE_MIN = 2;
export const CATALOG_COMPARE_MAX = 4;
const idList = z
  .string()
  .max(400, 'Seleção inválida')
  .transform((v) => [...new Set(v.split(',').filter(Boolean))])
  .pipe(z.array(UuidSchema).max(CATALOG_COMPARE_MAX, `Compare até ${CATALOG_COMPARE_MAX} itens`));
export const CatalogCompareQuerySchema = z
  .object({
    unitId: listShape.unitId,
    /** Apresentações, separadas por vírgula. */
    products: idList.optional(),
    /** Vacinas sem apresentação escolhida, separadas por vírgula. */
    vaccines: idList.optional(),
  })
  .superRefine((v, ctx) => {
    const size = (v.products?.length ?? 0) + (v.vaccines?.length ?? 0);
    if (size < CATALOG_COMPARE_MIN || size > CATALOG_COMPARE_MAX)
      ctx.addIssue({
        code: 'custom',
        path: ['products'],
        message: `Escolha de ${CATALOG_COMPARE_MIN} a ${CATALOG_COMPARE_MAX} itens`,
      });
  });
export type CatalogCompareQuery = z.input<typeof CatalogCompareQuerySchema>;
export type CatalogCompareQueryParsed = z.output<typeof CatalogCompareQuerySchema>;
/** Só informa: não diz que os produtos são equivalentes nem reserva dose. Sem custo, para qualquer perfil. */
export const CatalogCompareSchema = z
  .object({
    unitId: UuidSchema,
    sources: CatalogSourcesSchema,
    columns: z.array(
      z.object({
        key: z.string(),
        vaccine: z.object({
          id: UuidSchema,
          name: z.string(),
          abbreviation: z.string().nullable(),
          route: VaccineRouteSchema,
          immunizerType: ImmunizerTypeSchema.nullable(),
          status: ActiveStatusSchema,
        }),
        product: CatalogProductCardSchema.omit({ record: true }).nullable(),
        /** A ficha publicada da apresentação ou, sem ela, a da vacina. */
        clinical: CatalogClinicalSheetSchema.nullable(),
        units: z.array(
          z.object({
            unitId: UuidSchema,
            unitName: z.string(),
            availability: CatalogAvailabilitySchema,
            price: CatalogPriceSchema,
          }),
        ),
      }),
    ),
    /** Itens pedidos que não existem mais ou não estão ativos. */
    missing: z.number().int().min(0),
    checkedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'CatalogCompare' });
export type CatalogCompare = z.infer<typeof CatalogCompareSchema>;

// ---------------------------------------------------------------- cadastro parecido

export const CatalogSimilarQuerySchema = z.object({
  name: searchText(120).optional(),
  abbreviation: searchText(20).optional(),
  /** Apresentação: com a vacina, o nome comercial e o fabricante, o GTIN ou o registro ANVISA. */
  vaccineId: UuidSchema.optional(),
  tradeName: searchText(120).optional(),
  manufacturer: searchText(120).optional(),
  gtin: searchText(20).optional(),
  anvisaRegistration: searchText(24).optional(),
  /** O próprio cadastro, na edição. */
  excludeId: UuidSchema.optional(),
});
export type CatalogSimilarQuery = z.input<typeof CatalogSimilarQuerySchema>;
export type CatalogSimilarQueryParsed = z.output<typeof CatalogSimilarQuerySchema>;
export const CatalogSimilarSchema = z
  .object({
    items: z.array(
      z.object({
        kind: z.enum(['vaccine', 'product']),
        id: UuidSchema,
        vaccineId: UuidSchema,
        label: z.string(),
        status: ActiveStatusSchema,
        reason: z.enum(['same_name', 'similar_name', 'same_abbreviation', 'same_gtin', 'same_registration']),
      }),
    ),
  })
  .meta({ id: 'CatalogSimilar' });
export type CatalogSimilar = z.infer<typeof CatalogSimilarSchema>;
export const CATALOG_SIMILAR_REASON_LABELS: Record<CatalogSimilar['items'][number]['reason'], string> = {
  same_name: 'Mesmo nome',
  similar_name: 'Nome parecido',
  same_abbreviation: 'Mesma sigla',
  same_gtin: 'Mesmo GTIN',
  same_registration: 'Mesmo registro ANVISA',
};
