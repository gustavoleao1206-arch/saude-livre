import {
  AddressInputSchema,
  ClientCompanyCreateRequestSchema,
  CompanyContractCreateRequestSchema,
  ContractTermsInputSchema,
  importFieldInfo,
  type ImportFieldKey,
  IsoDateSchema,
} from '@sl/contracts';
import type { z } from 'zod';

/** O valor no formato do cadastro, ou o que está escrito e por que ele não serve. */
export type FieldCheck =
  | { readonly ok: true; readonly value: string | null }
  | { readonly ok: false; readonly value: string; readonly message: string };

const company = ClientCompanyCreateRequestSchema.shape;
const address = AddressInputSchema.shape;
const contract = CompanyContractCreateRequestSchema.shape;
const terms = ContractTermsInputSchema.shape;

/** As mesmas regras do cadastro manual: o PDF não abre exceção. */
const SCHEMAS: Record<Exclude<ImportFieldKey, 'unitId' | 'unitIds'>, z.ZodType> = {
  cnpj: company.cnpj,
  corporateName: company.corporateName,
  tradeName: company.tradeName,
  stateRegistration: company.stateRegistration,
  municipalRegistration: company.municipalRegistration,
  billingEmail: company.billingEmail,
  contactName: company.contactName,
  contactEmail: company.contactEmail,
  contactPhone: company.contactPhone,
  postalCode: address.postalCode,
  street: address.street,
  number: address.number,
  complement: address.complement,
  district: address.district,
  city: address.city,
  uf: address.uf,
  startsOn: contract.startsOn,
  endsOn: contract.endsOn,
  paymentTermDays: contract.paymentTermDays,
  installments: contract.installments,
  lateFinePercent: contract.lateFinePercent,
  lateInterestPercent: contract.lateInterestPercent,
  notes: contract.notes,
  externalNumber: terms.externalNumber,
  kind: terms.kind,
  object: terms.object,
  signedOn: terms.signedOn,
  indefinite: terms.indefinite,
  representativeName: terms.representativeName,
  representativeRole: terms.representativeRole,
  payer: terms.payer,
  receivingUnitId: terms.receivingUnitId,
  paymentMethod: terms.paymentMethod,
  paymentTermEvent: terms.paymentTermEvent,
  discountNotes: terms.discountNotes,
  adjustmentIndex: terms.adjustmentIndex,
  adjustmentMonths: terms.adjustmentMonths,
  nextAdjustmentOn: terms.nextAdjustmentOn,
  renewal: terms.renewal,
  renewalNoticeDays: terms.renewalNoticeDays,
  renewalNeedsPriceTable: terms.renewalNeedsPriceTable,
  terminationNoticeDays: terms.terminationNoticeDays,
  terminationNotes: terms.terminationNotes,
  beneficiaries: terms.beneficiaries,
  eligibility: terms.eligibility,
  responsibleUserId: terms.responsibleUserId,
  tableValidFrom: IsoDateSchema,
  tableValidTo: IsoDateSchema,
  amendmentNumber: terms.externalNumber,
  effectiveOn: IsoDateSchema,
};

export function checkField(key: ImportFieldKey, raw: string | null): FieldCheck {
  const text = raw?.trim() ?? '';
  if (text === '') return { ok: true, value: null };
  // As unidades são conferidas com as da rede, por quem as conhece.
  if (key === 'unitId' || key === 'unitIds') return { ok: true, value: text };
  const { type } = importFieldInfo(key);
  const input = type === 'integer' ? Number(text) : type === 'boolean' ? text === 'true' : text;
  const parsed = SCHEMAS[key].safeParse(input);
  if (!parsed.success) return { ok: false, value: text, message: parsed.error.issues[0]?.message ?? 'Valor inválido' };
  const value = parsed.data as string | number | boolean | null | undefined;
  if (value === null || value === undefined) return { ok: true, value: null };
  return { ok: true, value: type === 'percent' ? Number(value).toFixed(2) : String(value) };
}
