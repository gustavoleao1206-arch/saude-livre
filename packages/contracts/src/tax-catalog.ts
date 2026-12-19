import { z } from 'zod';
import { nullableFormField, onlyDigitsText } from './common.js';

/*
 * (0.69.0, ADR-0054 §10) Catálogo fiscal: a classificação do que se compra e os dados fiscais de quem vende. Nada é
 * obrigatório e nada é deduzido: a pessoa digita ou usa o que veio na última nota guardada em XML.
 */

const code = (digits: number, name: string) =>
  onlyDigitsText(20, `${name} inválido`).refine((v) => v.length === digits, `O ${name} tem ${String(digits)} dígitos`);

/** NCM (8 dígitos), com ou sem pontos. */
export const NcmSchema = code(8, 'NCM');
/** CEST (7 dígitos), com ou sem pontos. */
export const CestSchema = code(7, 'CEST');
/** Código de classificação tributária da CBS e do IBS (`cClassTrib`, 6 dígitos). */
export const TaxClassCodeSchema = code(6, 'código de classificação tributária');

export const formatNcm = (value: string): string => value.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1.$2.$3');
export const formatCest = (value: string): string => value.replace(/^(\d{2})(\d{3})(\d{2})$/, '$1.$2.$3');

/** Classificação fiscal de um item, nas respostas. */
export const itemTaxValueShape = {
  ncm: z.string().nullable().default(null),
  cest: z.string().nullable().default(null),
  taxClassCode: z.string().nullable().default(null),
};
/** Classificação fiscal de um item, na entrada. */
export const itemTaxInputShape = {
  ncm: nullableFormField(NcmSchema),
  cest: nullableFormField(CestSchema),
  taxClassCode: nullableFormField(TaxClassCodeSchema),
};

/** De qual nota veio a sugestão. */
const noteShape = { noteNumber: z.number().int(), issuedOn: z.iso.date(), issuerName: z.string() };

/** O que a última nota guardada em XML diz do item; nulo quando nenhuma nota o traz com NCM. */
export const ItemNoteHintSchema = z
  .object({
    hint: z
      .object({
        ...noteShape,
        ncm: z.string(),
        cest: z.string().nullable(),
        taxClassCode: z.string().nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'ItemNoteHint' });
export type ItemNoteHint = z.infer<typeof ItemNoteHintSchema>;

/** O que a última nota guardada em XML diz do fornecedor; nulo quando ele ainda não tem nota. */
export const SupplierNoteHintSchema = z
  .object({
    hint: z
      .object({
        ...noteShape,
        uf: z.string().nullable(),
        stateRegistration: z.string().nullable(),
        taxRegime: z.string().nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'SupplierNoteHint' });
export type SupplierNoteHint = z.infer<typeof SupplierNoteHintSchema>;
