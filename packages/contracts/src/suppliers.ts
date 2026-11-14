import { z } from 'zod';
import { CnpjSchema, CnpjValueSchema, PhoneNumberSchema, PhoneNumberValueSchema } from './br.js';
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
import { IsoDateSchema } from './patients.js';

/*
 * Fornecedores da rede (M03 2.4.3, 0.4.0). Ler: `suppliers.read`. Gerenciar: `suppliers.manage`
 * (rede). O contato comercial é dado de pessoa natural (LGPD): fora do `sl_readonly` e dos logs.
 */

/**
 * Situação da licença sanitária, calculada pela API no dia de hoje:
 * - `valid`: vale por mais de 30 dias;
 * - `expiring`: vence em até 30 dias;
 * - `expired`: vencida (pedido novo recusado; recebimento entra em quarentena, decisão 5);
 * - `missing`: sem validade informada (tratada como vencida).
 */
export const SUPPLIER_LICENSE_STATUSES = ['valid', 'expiring', 'expired', 'missing'] as const;
export const SupplierLicenseStatusSchema = z.enum(SUPPLIER_LICENSE_STATUSES);
export type SupplierLicenseStatus = z.infer<typeof SupplierLicenseStatusSchema>;
export const SUPPLIER_LICENSE_STATUS_LABELS: Record<SupplierLicenseStatus, string> = {
  valid: 'Licença válida',
  expiring: 'Licença vence em até 30 dias',
  expired: 'Licença vencida',
  missing: 'Sem validade da licença',
};
export const SUPPLIER_LICENSE_EXPIRING_DAYS = 30;

/** Situação da licença em `today` (AAAA-MM-DD). */
export function supplierLicenseStatus(validUntil: string | null, today: string): SupplierLicenseStatus {
  if (validUntil === null) return 'missing';
  if (validUntil < today) return 'expired';
  const days = (Date.parse(`${validUntil}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
  return days <= SUPPLIER_LICENSE_EXPIRING_DAYS ? 'expiring' : 'valid';
}

/** Licença que impede pedido novo e põe o recebimento em quarentena (decisão 5). */
export const isSupplierLicenseBlocking = (status: SupplierLicenseStatus): boolean =>
  status === 'expired' || status === 'missing';

export const SupplierSchema = z
  .object({
    id: UuidSchema,
    cnpj: CnpjValueSchema,
    corporateName: z.string(),
    tradeName: z.string().nullable(),
    contactName: z.string().nullable(),
    contactEmail: z.string().nullable(),
    contactPhone: PhoneNumberValueSchema.nullable(),
    /** Autorização de Funcionamento de Empresa (ANVISA). */
    afeNumber: z.string().nullable(),
    licenseNumber: z.string().nullable(),
    licenseValidUntil: IsoDateSchema.nullable(),
    licenseStatus: SupplierLicenseStatusSchema,
    status: ActiveStatusSchema,
    version: z.number().int().min(1),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'Supplier' });
export type Supplier = z.infer<typeof SupplierSchema>;

const optionalText = (min: number, max: number) => nullableFormField(cleanText(min, max));
const RegistrationNumberSchema = optionalText(2, 40);

const supplierFields = {
  corporateName: cleanText(2, 200),
  tradeName: optionalText(2, 200),
  contactName: optionalText(2, 120),
  contactEmail: nullableFormField(EmailSchema),
  contactPhone: nullableFormField(PhoneNumberSchema),
  afeNumber: RegistrationNumberSchema,
  licenseNumber: RegistrationNumberSchema,
  licenseValidUntil: nullableFormField(IsoDateSchema),
};

export const SupplierCreateRequestSchema = z
  .object({
    cnpj: CnpjSchema,
    corporateName: supplierFields.corporateName,
    tradeName: supplierFields.tradeName.default(null),
    contactName: supplierFields.contactName.default(null),
    contactEmail: supplierFields.contactEmail.default(null),
    contactPhone: supplierFields.contactPhone.default(null),
    afeNumber: supplierFields.afeNumber.default(null),
    licenseNumber: supplierFields.licenseNumber.default(null),
    licenseValidUntil: supplierFields.licenseValidUntil.default(null),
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
    afeNumber: supplierFields.afeNumber.optional(),
    licenseNumber: supplierFields.licenseNumber.optional(),
    licenseValidUntil: supplierFields.licenseValidUntil.optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), 'Informe ao menos um campo')
  .meta({ id: 'SupplierUpdateRequest' });
export type SupplierUpdateRequest = z.input<typeof SupplierUpdateRequestSchema>;

export const SupplierListQuerySchema = CursorQuerySchema.extend({
  status: ActiveStatusSchema.optional(),
  licenseStatus: SupplierLicenseStatusSchema.optional(),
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
