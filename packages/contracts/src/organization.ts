import { z } from 'zod';
import {
  BrTimezoneSchema,
  CepSchema,
  CepValueSchema,
  CnesSchema,
  CnesValueSchema,
  CnpjSchema,
  CnpjValueSchema,
  UfSchema,
} from './br.js';
import {
  ActiveStatusSchema,
  cleanText,
  CursorQuerySchema,
  IsoDateTimeSchema,
  nullableFormField,
  pageOf,
  searchText,
  UuidSchema,
} from './common.js';
import { AddressSchema, IsoDateSchema } from './patients.js';

// ---------------------------------------------------------------- Pessoas jurídicas (CNPJ)

// ---------------------------------------------------------------- Cartão CNPJ (0.21.0, ADR-0022)

/** Fonte da consulta do cartão CNPJ: `simulated` (fora de produção) ou `brasilapi` (dados abertos da Receita). */
export const CNPJ_LOOKUP_SOURCES = ['simulated', 'brasilapi'] as const;
export const CnpjLookupSourceSchema = z.enum(CNPJ_LOOKUP_SOURCES);
export type CnpjLookupSource = z.infer<typeof CnpjLookupSourceSchema>;
export const CNPJ_LOOKUP_SOURCE_LABELS: Record<CnpjLookupSource, string> = {
  simulated: 'Consulta simulada (sem valor oficial)',
  brasilapi: 'Receita Federal (dados abertos, via BrasilAPI)',
};

/** Atividade econômica: o código CNAE de 7 dígitos e a descrição. */
export const CnaeSchema = z.object({ code: z.string().regex(/^\d{7}$/), description: z.string() }).meta({ id: 'Cnae' });
export type Cnae = z.infer<typeof CnaeSchema>;

/** CNAE como no cartão: `8630-5/06`. */
export const formatCnae = (code: string): string => code.replace(/^(\d{4})(\d)(\d{2})$/, '$1-$2/$3');

/**
 * Os dados do cartão CNPJ, da última consulta na Receita (`POST /legal-entities/:id/receita-refresh`). Só dados da
 * empresa: o quadro de sócios (QSA), o telefone e o e-mail do cartão não são guardados (LGPD, ADR-0022).
 */
export const LegalEntityReceitaSchema = z
  .object({
    address: AddressSchema,
    mainCnae: CnaeSchema.nullable(),
    secondaryCnaes: z.array(CnaeSchema),
    /** A situação cadastral como a Receita escreve (ex.: "ATIVA"). */
    status: z.string().nullable(),
    statusDate: IsoDateSchema.nullable(),
    openedOn: IsoDateSchema.nullable(),
    legalNature: z.string().nullable(),
    /** O porte (ex.: "MICRO EMPRESA", "DEMAIS"). */
    size: z.string().nullable(),
    /** A razão social e o nome fantasia na Receita (o cadastro não é trocado; a tela mostra quando diferem). */
    corporateName: z.string().nullable(),
    tradeName: z.string().nullable(),
    checkedAt: IsoDateTimeSchema,
    source: CnpjLookupSourceSchema,
  })
  .meta({ id: 'LegalEntityReceita' });
export type LegalEntityReceita = z.infer<typeof LegalEntityReceitaSchema>;

export const LegalEntitySchema = z
  .object({
    id: UuidSchema,
    /** 14 caracteres sem máscara: 12 alfanuméricos + 2 dígitos (CNPJ numérico ou alfanumérico). */
    cnpj: CnpjValueSchema,
    corporateName: z.string(),
    tradeName: z.string().nullable(),
    status: ActiveStatusSchema,
    unitCount: z.number().int().min(0),
    /** (0.21.0) Os dados do cartão CNPJ da última consulta; nulo antes da primeira. */
    receita: LegalEntityReceitaSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'LegalEntity' });
export type LegalEntity = z.infer<typeof LegalEntitySchema>;

const TradeNameSchema = nullableFormField(cleanText(2, 200));

export const CreateLegalEntityRequestSchema = z
  .object({
    cnpj: CnpjSchema,
    corporateName: cleanText(2, 200),
    /** Opcional: ausente, null ou '' viram null. */
    tradeName: TradeNameSchema.default(null),
  })
  .meta({ id: 'CreateLegalEntityRequest' });
export type CreateLegalEntityRequest = z.input<typeof CreateLegalEntityRequestSchema>;

/** O CNPJ não muda depois de criado (cadastre outra pessoa jurídica). */
export const UpdateLegalEntityRequestSchema = z
  .object({
    corporateName: cleanText(2, 200).optional(),
    tradeName: TradeNameSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Informe ao menos um campo')
  .meta({ id: 'UpdateLegalEntityRequest' });
export type UpdateLegalEntityRequest = z.input<typeof UpdateLegalEntityRequestSchema>;

export const LegalEntityListQuerySchema = CursorQuerySchema.extend({
  status: ActiveStatusSchema.optional(),
  q: searchText(100).optional(),
});
export type LegalEntityListQuery = z.input<typeof LegalEntityListQuerySchema>;
export type LegalEntityListQueryParsed = z.output<typeof LegalEntityListQuerySchema>;

export const LegalEntityPageSchema = pageOf(LegalEntitySchema).meta({ id: 'LegalEntityPage' });
export type LegalEntityPage = z.infer<typeof LegalEntityPageSchema>;

// ---------------------------------------------------------------- Unidades

/** (0.21.0, ADR-0022) Endereço da unidade, preenchido à mão: duas unidades do mesmo CNPJ ficam em endereços diferentes. */
export const UnitAddressSchema = z
  .object({
    postalCode: CepValueSchema.nullable(),
    street: z.string().nullable(),
    number: z.string().nullable(),
    complement: z.string().nullable(),
    district: z.string().nullable(),
  })
  .meta({ id: 'UnitAddress' });
export type UnitAddress = z.infer<typeof UnitAddressSchema>;

/** Campos do endereço na ENTRADA (ausente, null ou '' viram null). */
const unitAddressInput = {
  postalCode: nullableFormField(CepSchema),
  street: nullableFormField(cleanText(1, 150)),
  number: nullableFormField(cleanText(1, 20)),
  complement: nullableFormField(cleanText(1, 120)),
  district: nullableFormField(cleanText(1, 80)),
};

export const UnitSchema = z
  .object({
    id: UuidSchema,
    legalEntityId: UuidSchema,
    legalEntityName: z.string(),
    name: z.string(),
    /** Código curto interno (ex.: "MCZ-01"), sempre em maiúsculas. */
    code: z.string().regex(/^[A-Z0-9][A-Z0-9-]{1,19}$/),
    city: z.string(),
    uf: UfSchema,
    timezone: BrTimezoneSchema,
    cnes: CnesValueSchema.nullable(),
    rndsOffline: z.boolean().optional(),
    /** (0.21.0) O endereço da unidade (a cidade e a UF ficam nos campos acima). */
    address: UnitAddressSchema,
    status: ActiveStatusSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'Unit' });
export type Unit = z.infer<typeof UnitSchema>;

/** Código da unidade na ENTRADA: aceita minúsculas e sai em maiúsculas. */
const UnitCodeSchema = z
  .string({ error: 'Informe o código da unidade' })
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]{1,19}$/, 'Use de 2 a 20 letras, números ou hífen')
  .toUpperCase();

const UnitCnesSchema = nullableFormField(CnesSchema);
const LegalEntityIdSchema = z.uuid({ error: 'Selecione o CNPJ' });

export const CreateUnitRequestSchema = z
  .object({
    legalEntityId: LegalEntityIdSchema,
    name: cleanText(2, 120),
    code: UnitCodeSchema,
    city: cleanText(2, 120),
    uf: UfSchema,
    timezone: BrTimezoneSchema,
    /** Opcional: ausente, null ou '' viram null. */
    cnes: UnitCnesSchema.default(null),
    rndsOffline: z.boolean().optional(),
    /** (0.21.0) O endereço, opcional. */
    postalCode: unitAddressInput.postalCode.default(null),
    street: unitAddressInput.street.default(null),
    number: unitAddressInput.number.default(null),
    complement: unitAddressInput.complement.default(null),
    district: unitAddressInput.district.default(null),
  })
  .meta({ id: 'CreateUnitRequest' });
export type CreateUnitRequest = z.input<typeof CreateUnitRequestSchema>;

/** A pessoa jurídica de uma unidade não muda (histórico fiscal). */
export const UpdateUnitRequestSchema = z
  .object({
    name: cleanText(2, 120).optional(),
    code: UnitCodeSchema.optional(),
    city: cleanText(2, 120).optional(),
    uf: UfSchema.optional(),
    timezone: BrTimezoneSchema.optional(),
    cnes: UnitCnesSchema.optional(),
    rndsOffline: z.boolean().optional(),
    postalCode: unitAddressInput.postalCode.optional(),
    street: unitAddressInput.street.optional(),
    number: unitAddressInput.number.optional(),
    complement: unitAddressInput.complement.optional(),
    district: unitAddressInput.district.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Informe ao menos um campo')
  .meta({ id: 'UpdateUnitRequest' });
export type UpdateUnitRequest = z.input<typeof UpdateUnitRequestSchema>;

export const UnitListQuerySchema = CursorQuerySchema.extend({
  status: ActiveStatusSchema.optional(),
  legalEntityId: UuidSchema.optional(),
  q: searchText(100).optional(),
});
export type UnitListQuery = z.input<typeof UnitListQuerySchema>;
export type UnitListQueryParsed = z.output<typeof UnitListQuerySchema>;

export const UnitPageSchema = pageOf(UnitSchema).meta({ id: 'UnitPage' });
export type UnitPage = z.infer<typeof UnitPageSchema>;
