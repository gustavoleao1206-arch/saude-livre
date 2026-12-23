import { z } from 'zod';
import {
  ActiveStatusSchema,
  cleanText,
  CursorQuerySchema,
  IsoDateTimeSchema,
  nullableFormField,
  hasOneDecimal,
  onlyDigitsText,
  pageOf,
  searchText,
  UuidSchema,
  VersionSchema,
} from './common.js';
import {
  RndsManufacturerCodeSchema,
  RndsManufacturerCodeValueSchema,
  SipniCodeSchema,
  SipniCodeValueSchema,
} from './rnds-terminology.js';
import { itemTaxInputShape, itemTaxValueShape } from './tax-catalog.js';

/*
 * Catálogo de vacinas da rede (M04 2.4.2, 0.4.0): a VACINA (o que se aplica) e a APRESENTAÇÃO
 * comercial (o que se compra e recebe: fabricante, registro ANVISA, GTIN e fatores de conversão).
 * Ler: `stock.read`. Gerenciar: `stock.catalog.manage` (rede, sensível).
 */

export const VACCINE_ROUTES = ['intramuscular', 'subcutaneous', 'intradermal', 'oral', 'intranasal'] as const;
export const VaccineRouteSchema = z.enum(VACCINE_ROUTES, { error: 'Selecione a via de administração' });
export type VaccineRoute = z.infer<typeof VaccineRouteSchema>;
export const VACCINE_ROUTE_LABELS: Record<VaccineRoute, string> = {
  intramuscular: 'Intramuscular',
  subcutaneous: 'Subcutânea',
  intradermal: 'Intradérmica',
  oral: 'Oral',
  intranasal: 'Intranasal',
};

/**
 * (0.79.0, ADR-0060 §2.11) O tipo do imunizante. Nulo até alguém confirmar: o CRM não deduz pelo nome.
 */
export const IMMUNIZER_TYPES = ['vaccine', 'monoclonal_antibody', 'immunoglobulin', 'serum'] as const;
export const ImmunizerTypeSchema = z.enum(IMMUNIZER_TYPES, { error: 'Selecione o tipo de imunizante' });
export type ImmunizerType = z.infer<typeof ImmunizerTypeSchema>;
export const IMMUNIZER_TYPE_LABELS: Record<ImmunizerType, string> = {
  vaccine: 'Vacina',
  monoclonal_antibody: 'Anticorpo monoclonal',
  immunoglobulin: 'Imunoglobulina',
  serum: 'Soro',
};

/**
 * Linha do CARTÃO DE VACINAS impresso da rede (modelo A4 de 22/11/2026, 0.9.0) em que a vacina entra.
 * Atributo do catálogo: quem cadastra a vacina escolhe a linha; `null` = "Outras vacinas" (o cartão não
 * tem linha para ela, por exemplo a meningocócica C). A regra de encaixe está em `vaccination-card.ts`.
 */
export const VACCINE_CARD_GROUPS = [
  'bcg',
  'hepatitis_b',
  'hexa_penta',
  'pneumococcal',
  'rotavirus',
  'yellow_fever',
  'meningo_acwy',
  'meningo_b',
  'hepatitis_a',
  'mmr',
  'varicella',
  'dtpa_ipv',
  'hpv',
  'zoster',
  'pneumo23',
  'dengue',
  'rsv',
  'influenza',
  'covid',
  'dtpa_adult',
  'campaign',
] as const;
export const VaccineCardGroupSchema = z.enum(VACCINE_CARD_GROUPS, { error: 'Selecione a linha do cartão' });
export type VaccineCardGroup = z.infer<typeof VaccineCardGroupSchema>;
/**
 * Linhas que a vacina cobre além da sua (0.10.0): as combinadas contam também para o esquema das outras
 * (hexavalente → Hepatite B; tetraviral → Varicela; hepatites A e B → as duas). Sem repetição.
 */
export const VaccineAlsoCoversSchema = z
  .array(VaccineCardGroupSchema)
  .max(VACCINE_CARD_GROUPS.length)
  .refine((v) => new Set(v).size === v.length, 'Linha repetida');
/** Títulos das linhas, como no cartão impresso. */
export const VACCINE_CARD_GROUP_LABELS: Record<VaccineCardGroup, string> = {
  bcg: 'BCG',
  hepatitis_b: 'Hepatite B',
  hexa_penta: 'Hexavalente / Pentavalente',
  pneumococcal: 'Pneumocócica',
  rotavirus: 'Rotavírus',
  yellow_fever: 'Febre Amarela',
  meningo_acwy: 'Meningo ACWY',
  meningo_b: 'Meningo B',
  hepatitis_a: 'Hepatite A',
  mmr: 'Tríplice/Tetra viral',
  varicella: 'Varicela',
  dtpa_ipv: 'DTPa + IPV',
  hpv: 'HPV',
  zoster: 'Herpes Zoster',
  pneumo23: 'Pneumo 23',
  dengue: 'Dengue',
  rsv: 'VSR',
  influenza: 'Influenza (gripe)',
  covid: 'COVID',
  dtpa_adult: 'DTPa (10 em 10 anos)',
  campaign: 'Campanha',
};

/**
 * Nome do catálogo normalizado para unicidade e busca (0.4.2): minúsculas, sem acento, letras e
 * DÍGITOS, espaços únicos. Diferente de `normalizePersonName` (que descarta dígitos): "HPV4" e
 * "HPV9", "Pneumocócica 13-valente" e "23-valente" são vacinas diferentes. A API grava
 * `vaccines.name_key` com esta função.
 */
export const normalizeCatalogName = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export const VaccineSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    abbreviation: z.string().nullable(),
    route: VaccineRouteSchema,
    /** Linha no cartão de vacinas (`null` = "Outras vacinas"). */
    cardGroup: VaccineCardGroupSchema.nullable(),
    /** Outras linhas que a vacina cobre nos esquemas (combinadas). */
    alsoCovers: z.array(VaccineCardGroupSchema),
    /** Código do imunobiológico na RNDS (SI-PNI, 0.22.2); nulo quando depende da apresentação ou falta conferir. */
    sipniCode: SipniCodeValueSchema.nullable().default(null),
    /** (0.79.0) Tipo do imunizante; nulo até alguém confirmar. */
    immunizerType: ImmunizerTypeSchema.nullable().default(null),
    status: ActiveStatusSchema,
    /** Apresentações ativas. */
    productCount: z.number().int().min(0),
    version: z.number().int().min(1),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'Vaccine' });
export type Vaccine = z.infer<typeof VaccineSchema>;

const AbbreviationSchema = nullableFormField(cleanText(1, 20));

/** Nome da vacina ou do insumo: a chave normalizada também precisa de 2 letras ou números (unicidade, CHECK do banco). */
export const CatalogNameSchema = cleanText(2, 120).refine(
  (v) => normalizeCatalogName(v).length >= 2,
  'Use ao menos 2 letras ou números',
);

export const VaccineCreateRequestSchema = z
  .object({
    name: CatalogNameSchema,
    abbreviation: AbbreviationSchema.default(null),
    route: VaccineRouteSchema,
    cardGroup: VaccineCardGroupSchema.nullable().default(null),
    alsoCovers: VaccineAlsoCoversSchema.default([]),
    sipniCode: nullableFormField(SipniCodeSchema).default(null),
    immunizerType: ImmunizerTypeSchema.nullable().default(null),
  })
  .meta({ id: 'VaccineCreateRequest' });
export type VaccineCreateRequest = z.input<typeof VaccineCreateRequestSchema>;

export const VaccineUpdateRequestSchema = z
  .object({
    version: VersionSchema,
    name: CatalogNameSchema.optional(),
    abbreviation: AbbreviationSchema.optional(),
    route: VaccineRouteSchema.optional(),
    cardGroup: VaccineCardGroupSchema.nullable().optional(),
    alsoCovers: VaccineAlsoCoversSchema.optional(),
    sipniCode: nullableFormField(SipniCodeSchema).optional(),
    immunizerType: ImmunizerTypeSchema.nullable().optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), 'Informe ao menos um campo')
  .meta({ id: 'VaccineUpdateRequest' });
export type VaccineUpdateRequest = z.input<typeof VaccineUpdateRequestSchema>;

/** Corpo de desativar/reativar (vacina, apresentação, fornecedor, equipamento). */
export const VersionedRequestSchema = z.object({ version: VersionSchema }).meta({ id: 'VersionedRequest' });
export type VersionedRequest = z.input<typeof VersionedRequestSchema>;

export const VaccineListQuerySchema = CursorQuerySchema.extend({
  status: ActiveStatusSchema.optional(),
  q: searchText(100).optional(),
});
export type VaccineListQuery = z.input<typeof VaccineListQuerySchema>;
export type VaccineListQueryParsed = z.output<typeof VaccineListQuerySchema>;

export const VaccinePageSchema = pageOf(VaccineSchema).meta({ id: 'VaccinePage' });
export type VaccinePage = z.infer<typeof VaccinePageSchema>;

// ---------------------------------------------------------------- GTIN e registro ANVISA

/** GTIN-8, 12, 13 ou 14 com o dígito verificador (módulo 10, pesos 3 e 1 da direita). */
export function isValidGtin(value: string): boolean {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(value)) return false;
  const digits = value.split('').map(Number);
  const check = digits.pop() as number;
  const sum = digits.reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

export const GtinSchema = onlyDigitsText(20, 'GTIN inválido').refine(isValidGtin, 'GTIN inválido: confira os dígitos');
export const GtinValueSchema = z.string().regex(/^(\d{8}|\d{12}|\d{13}|\d{14})$/);

/** Registro do medicamento na ANVISA: 13 dígitos (com ou sem a máscara). */
export const AnvisaRegistrationSchema = onlyDigitsText(24, 'Registro ANVISA inválido').refine(
  (v) => /^\d{13}$/.test(v),
  'O registro ANVISA tem 13 dígitos',
);
export const AnvisaRegistrationValueSchema = z.string().regex(/^\d{13}$/);

// ---------------------------------------------------------------- apresentações

/** Faixa de conservação em °C (1 casa decimal). */
export const TemperatureSchema = z
  .number({ error: 'Informe a temperatura' })
  .min(-90, 'Temperatura fora do intervalo')
  .max(60, 'Temperatura fora do intervalo')
  .refine(hasOneDecimal, 'Use no máximo 1 casa decimal');

/** (0.93.0, ADR-0070) Volume do frasco ou da seringa, em mL, com até 3 casas. */
export const VolumeMlSchema = z
  .number({ error: 'Informe o volume em mL' })
  .min(0.01, 'O volume precisa ser maior que zero')
  .max(100, 'Volume fora do intervalo')
  .refine((v) => Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6, 'Use no máximo 3 casas decimais');

const productConversionShape = {
  /** Doses por frasco (1 = monodose). */
  dosesPerVial: z.number({ error: 'Informe as doses por frasco' }).int().min(1).max(50),
  /** Frascos por embalagem. */
  vialsPerPack: z.number({ error: 'Informe os frascos por embalagem' }).int().min(1).max(1000),
  /** Validade depois de aberto, em horas (obrigatória para multidose). */
  openVialHours: z.number().int().min(1).max(720).nullable(),
  storageMinC: TemperatureSchema,
  storageMaxC: TemperatureSchema,
};

export const VaccineProductSchema = z
  .object({
    id: UuidSchema,
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    manufacturer: z.string(),
    tradeName: z.string(),
    anvisaRegistration: AnvisaRegistrationValueSchema,
    gtin: GtinValueSchema.nullable(),
    /**
     * Código do SI-PNI desta apresentação (0.22.2), quando difere do da vacina: hepatite A infantil ou adulto,
     * vírus sincicial com ou sem adjuvante, nirsevimabe 0,5 ou 1,0 ml. Nulo = vale o da vacina.
     */
    sipniCode: SipniCodeValueSchema.nullable().default(null),
    /** Código do fabricante na RNDS (BRFabricantePNI, 0.26.0), que o envio exige; nulo até o cadastro. */
    rndsManufacturerCode: RndsManufacturerCodeValueSchema.nullable().default(null),
    /** (0.69.0) Classificação fiscal: nula até alguém preencher. */
    ...itemTaxValueShape,
    ...productConversionShape,
    /** (0.93.0) Só ajuda a reconhecer a caixa: nunca entra no cálculo de doses. Nulo até alguém preencher. */
    volumeMl: z.number().nullable().optional(),
    /**
     * Já usada num pedido, recebimento ou lote: fatores de conversão, faixa e validade depois de
     * aberto não mudam mais (cadastre uma apresentação nova).
     */
    locked: z.boolean(),
    status: ActiveStatusSchema,
    version: z.number().int().min(1),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'VaccineProduct' });
export type VaccineProduct = z.infer<typeof VaccineProductSchema>;

const checkConversion = (
  v: { dosesPerVial?: number; openVialHours?: number | null; storageMinC?: number; storageMaxC?: number },
  ctx: z.RefinementCtx,
) => {
  if (v.dosesPerVial !== undefined && v.dosesPerVial > 1 && v.openVialHours === null) {
    ctx.addIssue({
      code: 'custom',
      path: ['openVialHours'],
      message: 'Informe a validade depois de aberto (multidose)',
    });
  }
  if (v.storageMinC !== undefined && v.storageMaxC !== undefined && v.storageMinC >= v.storageMaxC) {
    ctx.addIssue({ code: 'custom', path: ['storageMaxC'], message: 'A máxima deve ser maior que a mínima' });
  }
};

export const VaccineProductCreateRequestSchema = z
  .object({
    vaccineId: z.uuid({ error: 'Selecione a vacina' }),
    manufacturer: cleanText(2, 120),
    tradeName: cleanText(2, 120),
    anvisaRegistration: AnvisaRegistrationSchema,
    gtin: nullableFormField(GtinSchema).default(null),
    sipniCode: nullableFormField(SipniCodeSchema).default(null),
    rndsManufacturerCode: nullableFormField(RndsManufacturerCodeSchema).default(null),
    ncm: itemTaxInputShape.ncm.default(null),
    cest: itemTaxInputShape.cest.default(null),
    taxClassCode: itemTaxInputShape.taxClassCode.default(null),
    dosesPerVial: productConversionShape.dosesPerVial,
    vialsPerPack: productConversionShape.vialsPerPack,
    openVialHours: productConversionShape.openVialHours.default(null),
    volumeMl: VolumeMlSchema.nullable().default(null),
    storageMinC: TemperatureSchema.default(2),
    storageMaxC: TemperatureSchema.default(8),
  })
  .superRefine(checkConversion)
  .meta({ id: 'VaccineProductCreateRequest' });
export type VaccineProductCreateRequest = z.input<typeof VaccineProductCreateRequestSchema>;

/**
 * Fatores, faixa e validade depois de aberto só mudam enquanto `locked` for falso
 * (`catalog.locked_after_use`). A vacina da apresentação não muda.
 */
export const VaccineProductUpdateRequestSchema = z
  .object({
    version: VersionSchema,
    manufacturer: cleanText(2, 120).optional(),
    tradeName: cleanText(2, 120).optional(),
    anvisaRegistration: AnvisaRegistrationSchema.optional(),
    gtin: nullableFormField(GtinSchema).optional(),
    sipniCode: nullableFormField(SipniCodeSchema).optional(),
    rndsManufacturerCode: nullableFormField(RndsManufacturerCodeSchema).optional(),
    ncm: itemTaxInputShape.ncm.optional(),
    cest: itemTaxInputShape.cest.optional(),
    taxClassCode: itemTaxInputShape.taxClassCode.optional(),
    dosesPerVial: productConversionShape.dosesPerVial.optional(),
    vialsPerPack: productConversionShape.vialsPerPack.optional(),
    openVialHours: productConversionShape.openVialHours.optional(),
    volumeMl: VolumeMlSchema.nullable().optional(),
    storageMinC: TemperatureSchema.optional(),
    storageMaxC: TemperatureSchema.optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), 'Informe ao menos um campo')
  .meta({ id: 'VaccineProductUpdateRequest' });
export type VaccineProductUpdateRequest = z.input<typeof VaccineProductUpdateRequestSchema>;

/** Campos que travam depois do primeiro uso. */
export const VACCINE_PRODUCT_LOCKED_FIELDS = [
  'dosesPerVial',
  'vialsPerPack',
  'openVialHours',
  'storageMinC',
  'storageMaxC',
] as const;

export const VaccineProductListQuerySchema = CursorQuerySchema.extend({
  vaccineId: UuidSchema.optional(),
  status: ActiveStatusSchema.optional(),
  /** Nome comercial, fabricante, GTIN ou registro ANVISA. */
  q: searchText(100).optional(),
});
export type VaccineProductListQuery = z.input<typeof VaccineProductListQuerySchema>;
export type VaccineProductListQueryParsed = z.output<typeof VaccineProductListQuerySchema>;

export const VaccineProductPageSchema = pageOf(VaccineProductSchema).meta({ id: 'VaccineProductPage' });
export type VaccineProductPage = z.infer<typeof VaccineProductPageSchema>;
