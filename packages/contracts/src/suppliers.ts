import { z } from 'zod';
import { CnpjSchema, CnpjValueSchema, PhoneNumberSchema, PhoneNumberValueSchema, UfSchema } from './br.js';
import {
  ActiveStatusSchema,
  cleanText,
  CursorQuerySchema,
  EmailSchema,
  IsoDateTimeSchema,
  nullableFormField,
  pageOf,
  searchText,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { CnpjLookupSourceSchema } from './organization.js';

/*
 * Fornecedores da rede (M03 2.4.3, 0.4.0). Ler: `suppliers.read`. Gerenciar: `suppliers.manage`
 * (rede). O contato comercial é dado de pessoa natural (LGPD): fora do `sl_readonly` e dos logs.
 *
 * 0.13.1 (proprietário, 23/11/2026): o cadastro não tem mais AFE, licença sanitária nem a validade
 * da licença. Com isso, a licença deixa de recusar pedido e de pôr o recebimento em quarentena
 * (a decisão 5 do M03/M04 foi revogada).
 */

/** (0.69.0) Regime do fornecedor, com o código da NF-e (`CRT`; rótulos em `NFE_TAX_REGIME_LABELS`). */
export const SUPPLIER_TAX_REGIMES = ['3', '1', '2', '4'] as const;
export const SupplierTaxRegimeSchema = z.enum(SUPPLIER_TAX_REGIMES, { error: 'Selecione o regime tributário' });
export type SupplierTaxRegime = z.infer<typeof SupplierTaxRegimeSchema>;

export const SupplierSchema = z
  .object({
    id: UuidSchema,
    cnpj: CnpjValueSchema,
    corporateName: z.string(),
    tradeName: z.string().nullable(),
    contactName: z.string().nullable(),
    contactEmail: z.string().nullable(),
    contactPhone: PhoneNumberValueSchema.nullable(),
    /** (0.69.0) Dados fiscais: nulos até alguém preencher. */
    uf: UfSchema.nullable().default(null),
    stateRegistration: z.string().nullable().default(null),
    taxRegime: SupplierTaxRegimeSchema.nullable().default(null),
    status: ActiveStatusSchema,
    version: z.number().int().min(1),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'Supplier' });
export type Supplier = z.infer<typeof SupplierSchema>;

const optionalText = (min: number, max: number) => nullableFormField(cleanText(min, max));

const supplierFields = {
  corporateName: cleanText(2, 200),
  tradeName: optionalText(2, 200),
  contactName: optionalText(2, 120),
  contactEmail: nullableFormField(EmailSchema),
  contactPhone: nullableFormField(PhoneNumberSchema),
  uf: nullableFormField(UfSchema),
  /** Inscrição estadual ("ISENTO" vale). */
  stateRegistration: optionalText(2, 20),
  taxRegime: nullableFormField(SupplierTaxRegimeSchema),
};

export const SupplierCreateRequestSchema = z
  .object({
    cnpj: CnpjSchema,
    corporateName: supplierFields.corporateName,
    tradeName: supplierFields.tradeName.default(null),
    contactName: supplierFields.contactName.default(null),
    contactEmail: supplierFields.contactEmail.default(null),
    contactPhone: supplierFields.contactPhone.default(null),
    uf: supplierFields.uf.default(null),
    stateRegistration: supplierFields.stateRegistration.default(null),
    taxRegime: supplierFields.taxRegime.default(null),
  })
  .meta({ id: 'SupplierCreateRequest' });
export type SupplierCreateRequest = z.input<typeof SupplierCreateRequestSchema>;

/** O CNPJ não muda (cadastre outro fornecedor). */
export const SupplierUpdateRequestSchema = z
  .object({
    version: VersionSchema,
    corporateName: supplierFields.corporateName.optional(),
    tradeName: supplierFields.tradeName.optional(),
    contactName: supplierFields.contactName.optional(),
    contactEmail: supplierFields.contactEmail.optional(),
    contactPhone: supplierFields.contactPhone.optional(),
    uf: supplierFields.uf.optional(),
    stateRegistration: supplierFields.stateRegistration.optional(),
    taxRegime: supplierFields.taxRegime.optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), 'Informe ao menos um campo')
  .meta({ id: 'SupplierUpdateRequest' });
export type SupplierUpdateRequest = z.input<typeof SupplierUpdateRequestSchema>;

export const SupplierListQuerySchema = CursorQuerySchema.extend({
  status: ActiveStatusSchema.optional(),
  /** Razão social, nome fantasia ou CNPJ. */
  q: searchText(100).optional(),
});
export type SupplierListQuery = z.input<typeof SupplierListQuerySchema>;
export type SupplierListQueryParsed = z.output<typeof SupplierListQuerySchema>;

/**
 * Item da LISTA de fornecedores (0.4.2): sem o contato comercial (dado de pessoa natural). A tela
 * de escolha do fornecedor não precisa dele; só o detalhe (`GET /suppliers/:id`) o traz (LGPD,
 * minimização).
 */
export const SupplierListItemSchema = SupplierSchema.omit({
  contactName: true,
  contactEmail: true,
  contactPhone: true,
}).meta({ id: 'SupplierListItem' });
export type SupplierListItem = z.infer<typeof SupplierListItemSchema>;

export const SupplierPageSchema = pageOf(SupplierListItemSchema).meta({ id: 'SupplierPage' });
export type SupplierPage = z.infer<typeof SupplierPageSchema>;

// ---------------------------------------------------------------- busca pelo CNPJ (0.39.0, ADR-0037)

/** Buscas de fornecedor pelo CNPJ na Receita por pessoa em uma hora (o fornecedor já cadastrado não conta). */
export const SUPPLIER_CNPJ_LOOKUPS_PER_HOUR = 60;

/**
 * `POST /suppliers/cnpj-lookup` (`suppliers.manage`, rede): o operador digita só o CNPJ. O CNPJ vai no corpo (nunca na
 * URL). Já cadastrado na rede, volta o cadastro e a Receita não é consultada.
 */
export const SupplierCnpjLookupRequestSchema = z.object({ cnpj: CnpjSchema }).meta({ id: 'SupplierCnpjLookupRequest' });
export type SupplierCnpjLookupRequest = z.input<typeof SupplierCnpjLookupRequestSchema>;

/**
 * O resultado da busca: `existing` (o fornecedor já cadastrado) ou `receita` (o que o cartão CNPJ traz para preencher o
 * cadastro). Só dados da empresa: o quadro de sócios, o telefone e o e-mail do cartão não são lidos (LGPD, ADR-0022);
 * o contato comercial continua digitado pelo operador.
 */
export const SupplierCnpjLookupSchema = z
  .object({
    cnpj: CnpjValueSchema,
    existing: z
      .object({
        id: UuidSchema,
        corporateName: z.string(),
        tradeName: z.string().nullable(),
        status: ActiveStatusSchema,
      })
      .nullable(),
    receita: z
      .object({
        corporateName: z.string().nullable(),
        tradeName: z.string().nullable(),
        /** A situação cadastral como a Receita escreve (ex.: "ATIVA"); a tela avisa quando não é ativa. */
        status: z.string().nullable(),
        city: z.string().nullable(),
        uf: z.string().nullable(),
        source: CnpjLookupSourceSchema,
      })
      .nullable(),
  })
  .meta({ id: 'SupplierCnpjLookup' });
export type SupplierCnpjLookup = z.infer<typeof SupplierCnpjLookupSchema>;
