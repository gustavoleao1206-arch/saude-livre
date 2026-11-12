import { z } from 'zod';
import { BrTimezoneSchema, CnesSchema, CnesValueSchema, CnpjSchema, CnpjValueSchema, UfSchema } from './br.js';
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

// ---------------------------------------------------------------- Pessoas jurídicas (CNPJ)

export const LegalEntitySchema = z
  .object({
    id: UuidSchema,
    /** 14 caracteres sem máscara: 12 alfanuméricos + 2 dígitos (CNPJ numérico ou alfanumérico). */
    cnpj: CnpjValueSchema,
    corporateName: z.string(),
    tradeName: z.string().nullable(),
    status: ActiveStatusSchema,
    unitCount: z.number().int().min(0),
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
