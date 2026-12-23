import { z } from 'zod';
import { CnpjSchema, CnpjValueSchema, PhoneNumberSchema, PhoneNumberValueSchema } from './br.js';
import {
  ActiveStatusSchema,
  cleanMultilineText,
  cleanText,
  CursorQuerySchema,
  EmailSchema,
  hasNoDuplicates,
  IsoDateTimeSchema,
  nullableFormField,
  pageOf,
  PersonStampSchema,
  ReasonStampSchema,
  searchText,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { PercentSchema, PercentValueSchema } from './finance.js';
import { MoneySchema, MoneyValueSchema } from './money.js';
import { AddressInputSchema, AddressSchema, IsoDateSchema } from './patients.js';
import {
  ContractAmendmentSchema,
  ContractDeadlineSchema,
  ContractPayerSchema,
  ContractPriceItemsInputSchema,
  ContractPriceTableSchema,
  ContractTermsInputSchema,
  ContractTermsSchema,
  ContractValiditySchema,
} from './company-terms.js';
import { ContractItemKindSchema } from './sales.js';
import { ContractWithholdingSchema } from './withholdings.js';

/*
 * Empresas clientes e contratos (M05, Etapa 4b, 0.6.0; `.ai/architecture/M05-M06-vendas-financeiro.md`,
 * 2.4.9, e `.ai/architecture/C-14-execucao.md`).
 *
 * Módulo próprio (`companies`) para que o Financeiro gira as empresas sem ler as vendas (dado de saúde).
 * Ler: `companies.read` (lista mínima; contratos só das unidades com a permissão, ou de rede).
 * Gerir: `companies.manage` (rede, sensível): cadastro, contato, contratos e as transições.
 *
 * LGPD: o contato da empresa é pessoa natural. Fica fora da lista, da auditoria, da idempotência e dos
 * logs; só o detalhe o traz, a quem tem `companies.manage`, e essa leitura é auditada
 * (`client_company.contact_viewed`).
 */

// ---------------------------------------------------------------- empresas

const optionalText = (min: number, max: number) => nullableFormField(cleanText(min, max));
const RegistrationSchema = optionalText(2, 30);

const companyFields = {
  corporateName: cleanText(2, 200),
  tradeName: optionalText(2, 200),
  /** Inscrição estadual ("ISENTO" vale). */
  stateRegistration: RegistrationSchema,
  municipalRegistration: RegistrationSchema,
  /** E-mail para onde vai a cobrança (do setor da empresa, não de uma pessoa). */
  billingEmail: nullableFormField(EmailSchema),
  contactName: optionalText(2, 120),
  contactEmail: nullableFormField(EmailSchema),
  contactPhone: nullableFormField(PhoneNumberSchema),
};

/** Contato da empresa (pessoa natural): só no detalhe, para `companies.manage`. */
export const ClientCompanyContactSchema = z
  .object({
    name: z.string().nullable(),
    email: z.string().nullable(),
    phone: PhoneNumberValueSchema.nullable(),
  })
  .meta({ id: 'ClientCompanyContact' });
export type ClientCompanyContact = z.infer<typeof ClientCompanyContactSchema>;

export const ClientCompanySchema = z
  .object({
    id: UuidSchema,
    cnpj: CnpjValueSchema,
    corporateName: z.string(),
    tradeName: z.string().nullable(),
    stateRegistration: z.string().nullable(),
    municipalRegistration: z.string().nullable(),
    billingEmail: z.string().nullable(),
    address: AddressSchema,
    /**
     * Contato (pessoa natural). Nulo para quem não tem `companies.manage` (`contactHidden` verdadeiro) e
     * quando não há contato. A leitura com o contato fica na auditoria.
     */
    contact: ClientCompanyContactSchema.nullable(),
    contactHidden: z.boolean(),
    /** Contratos ativos (qualquer unidade): a desativação não os encerra. */
    activeContracts: z.number().int().min(0),
    status: ActiveStatusSchema,
    version: z.number().int().min(1),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'ClientCompany' });
export type ClientCompany = z.infer<typeof ClientCompanySchema>;

/** Item da LISTA de empresas: mínimo (2.4.9). */
export const ClientCompanyListItemSchema = z
  .object({
    id: UuidSchema,
    cnpj: CnpjValueSchema,
    corporateName: z.string(),
    tradeName: z.string().nullable(),
    status: ActiveStatusSchema,
    /** (0.89.0) Contratos valendo hoje e o próximo fim de vigência, só das unidades que a pessoa lê. */
    contractsInForce: z.number().int().min(0),
    nextEndsOn: IsoDateSchema.nullable(),
    version: z.number().int().min(1),
  })
  .meta({ id: 'ClientCompanyListItem' });
export type ClientCompanyListItem = z.infer<typeof ClientCompanyListItemSchema>;

export const ClientCompanyPageSchema = pageOf(ClientCompanyListItemSchema).meta({ id: 'ClientCompanyPage' });
export type ClientCompanyPage = z.infer<typeof ClientCompanyPageSchema>;

export const ClientCompanyListQuerySchema = CursorQuerySchema.extend({
  status: ActiveStatusSchema.optional(),
  /** (0.89.0) Empresas com contrato que atende a unidade. */
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
});
/**
 * (0.6.2, decisão 32) Busca por razão social, nome fantasia ou CNPJ, no corpo (`POST /client-companies/search`):
 * a razão social de MEI costuma trazer nome e CPF, e o texto fica fora da URL, como na busca de pessoas.
 */
export const ClientCompanySearchRequestSchema = ClientCompanyListQuerySchema.extend({
  q: searchText(100),
}).meta({ id: 'ClientCompanySearchRequest' });
export type ClientCompanySearchRequest = z.input<typeof ClientCompanySearchRequestSchema>;
export type ClientCompanySearchRequestParsed = z.output<typeof ClientCompanySearchRequestSchema>;
export type ClientCompanyListQuery = z.input<typeof ClientCompanyListQuerySchema>;
export type ClientCompanyListQueryParsed = z.output<typeof ClientCompanyListQuerySchema>;

export const ClientCompanyCreateRequestSchema = z
  .object({
    cnpj: CnpjSchema,
    corporateName: companyFields.corporateName,
    tradeName: companyFields.tradeName.default(null),
    stateRegistration: companyFields.stateRegistration.default(null),
    municipalRegistration: companyFields.municipalRegistration.default(null),
    billingEmail: companyFields.billingEmail.default(null),
    address: AddressInputSchema.nullable().default(null),
    contactName: companyFields.contactName.default(null),
    contactEmail: companyFields.contactEmail.default(null),
    contactPhone: companyFields.contactPhone.default(null),
  })
  .meta({ id: 'ClientCompanyCreateRequest' });
export type ClientCompanyCreateRequest = z.input<typeof ClientCompanyCreateRequestSchema>;

/** O CNPJ não muda (cadastre outra empresa). `address`, quando vem, substitui o endereço inteiro. */
export const ClientCompanyUpdateRequestSchema = z
  .object({
    version: VersionSchema,
    corporateName: companyFields.corporateName.optional(),
    tradeName: companyFields.tradeName.optional(),
    stateRegistration: companyFields.stateRegistration.optional(),
    municipalRegistration: companyFields.municipalRegistration.optional(),
    billingEmail: companyFields.billingEmail.optional(),
    address: AddressInputSchema.nullable().optional(),
    contactName: companyFields.contactName.optional(),
    contactEmail: companyFields.contactEmail.optional(),
    contactPhone: companyFields.contactPhone.optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), 'Informe ao menos um campo')
  .meta({ id: 'ClientCompanyUpdateRequest' });
export type ClientCompanyUpdateRequest = z.input<typeof ClientCompanyUpdateRequestSchema>;

// ---------------------------------------------------------------- contratos

/**
 * Situações do contrato (2.4.9):
 * - `draft`: rascunho, editável (preços incluídos);
 * - `active`: vale para vender dentro da vigência;
 * - `ended`: encerrado à mão; as doses já vendidas continuam valendo (decisões 8 e 15);
 * - `cancelled`: cancelado, só sem venda.
 */
export const COMPANY_CONTRACT_STATUSES = ['draft', 'active', 'ended', 'cancelled'] as const;
export const CompanyContractStatusSchema = z.enum(COMPANY_CONTRACT_STATUSES, { error: 'Selecione a situação' });
export type CompanyContractStatus = z.infer<typeof CompanyContractStatusSchema>;
export const COMPANY_CONTRACT_STATUS_LABELS: Record<CompanyContractStatus, string> = {
  draft: 'Rascunho',
  active: 'Ativo',
  ended: 'Encerrado',
  cancelled: 'Cancelado',
};

/** Modalidade: pré-pago nesta etapa (decisão 8); o pós-pago chega com as aplicações (M08). */
export const COMPANY_CONTRACT_MODALITIES = ['prepaid'] as const;
export const CompanyContractModalitySchema = z.enum(COMPANY_CONTRACT_MODALITIES, {
  error: 'Selecione a modalidade',
});
export type CompanyContractModality = z.infer<typeof CompanyContractModalitySchema>;
export const COMPANY_CONTRACT_MODALITY_LABELS: Record<CompanyContractModality, string> = {
  prepaid: 'Pré-pago (a empresa compra as doses e paga pela fatura)',
};

export const MAX_CONTRACT_PAYMENT_TERM_DAYS = 180;
export const MAX_CONTRACT_INSTALLMENTS = 12;
export const MAX_CONTRACT_PRICES = 200;
/** Multa máxima por atraso (%), sugerida na baixa. */
export const MAX_CONTRACT_LATE_FINE_PERCENT = 20;
/** Juros de mora máximos (% ao mês), sugeridos na baixa. */
export const MAX_CONTRACT_LATE_INTEREST_PERCENT = 10;

/** Contrato ativo e com hoje dentro da vigência (o dia é o da unidade). */
export const isContractInForce = (
  contract: { status: CompanyContractStatus; startsOn: string; endsOn: string | null },
  today: string,
): boolean =>
  contract.status === 'active' && contract.startsOn <= today && (contract.endsOn === null || today <= contract.endsOn);

export const CompanyContractPriceSchema = z
  .object({
    itemKind: ContractItemKindSchema,
    itemId: UuidSchema,
    itemName: z.string(),
    price: MoneyValueSchema,
  })
  .meta({ id: 'CompanyContractPrice' });
export type CompanyContractPrice = z.infer<typeof CompanyContractPriceSchema>;

export const CompanyRefSchema = z
  .object({
    id: UuidSchema,
    cnpj: CnpjValueSchema,
    corporateName: z.string(),
    tradeName: z.string().nullable(),
  })
  .meta({ id: 'CompanyRef' });
export type CompanyRef = z.infer<typeof CompanyRefSchema>;

const contractCore = {
  id: UuidSchema,
  /** Número sequencial por rede. */
  number: z.number().int().min(1),
  company: CompanyRefSchema,
  unitId: UuidSchema,
  unitName: z.string(),
  startsOn: IsoDateSchema,
  endsOn: IsoDateSchema.nullable(),
  /** Hoje (no dia da unidade) dentro da vigência e com o contrato ativo. */
  inForce: z.boolean(),
  /** (0.89.0) A validade de hoje, separada da situação: "Ativo" pode ainda não ter começado. */
  validity: ContractValiditySchema,
  /** (0.89.0) As unidades atendidas, a responsável primeiro. */
  units: z.array(z.object({ id: UuidSchema, name: z.string() })),
  /** (0.89.0) O número escrito no contrato. */
  externalNumber: z.string().nullable(),
  /** (0.89.0) Quem paga. `beneficiary`: convênio, vendido à pessoa no caixa. */
  payer: ContractPayerSchema,
  paymentTermDays: z.number().int().min(0).max(MAX_CONTRACT_PAYMENT_TERM_DAYS),
  installments: z.number().int().min(1).max(MAX_CONTRACT_INSTALLMENTS),
  lateFinePercent: PercentValueSchema,
  lateInterestPercent: PercentValueSchema,
  modality: CompanyContractModalitySchema,
  status: CompanyContractStatusSchema,
  /** Vendas confirmadas pelo contrato (com elas, o contrato não se cancela). */
  salesCount: z.number().int().min(0),
  version: z.number().int().min(1),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
};

export const CompanyContractListItemSchema = z.object(contractCore).meta({ id: 'CompanyContractListItem' });
export type CompanyContractListItem = z.infer<typeof CompanyContractListItemSchema>;

export const CompanyContractSchema = z
  .object({
    ...contractCore,
    notes: z.string().nullable(),
    /** Vacinas e serviços avulsos da tabela que vale (0.89.0: a versão completa está em `priceTables`). */
    prices: z.array(CompanyContractPriceSchema),
    /** (0.89.0, ADR-0067) */
    terms: ContractTermsSchema,
    /** Da mais nova para a mais antiga. */
    priceTables: z.array(ContractPriceTableSchema),
    amendments: z.array(ContractAmendmentSchema),
    deadlines: z.array(ContractDeadlineSchema),
    /** (0.76.0, ADR-0057 §4) A retenção na fonte que vale agora; nulo enquanto ninguém informou (sem retenção). */
    withholding: ContractWithholdingSchema.nullable(),
    created: PersonStampSchema,
    /** (0.89.0, ADR-0067) No rascunho, quem lançou ou alterou não ativa: `POST …/activate` responde `contract.self_approval`. */
    activationNeedsOther: z.boolean(),
    activated: PersonStampSchema.nullable(),
    ended: ReasonStampSchema.nullable(),
    cancelled: ReasonStampSchema.nullable(),
  })
  .meta({ id: 'CompanyContract' });
export type CompanyContract = z.infer<typeof CompanyContractSchema>;

export const CompanyContractPageSchema = pageOf(CompanyContractListItemSchema).meta({ id: 'CompanyContractPage' });
export type CompanyContractPage = z.infer<typeof CompanyContractPageSchema>;

export const CompanyContractListQuerySchema = CursorQuerySchema.extend({
  companyId: z.uuid({ error: 'Selecione a empresa' }).optional(),
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  status: CompanyContractStatusSchema.optional(),
});
export type CompanyContractListQuery = z.input<typeof CompanyContractListQuerySchema>;
export type CompanyContractListQueryParsed = z.output<typeof CompanyContractListQuerySchema>;

/** (0.89.0) Filtro de vigência da lista de contratos. */
export const CONTRACT_VALIDITY_FILTERS = ['in_force', 'expiring', 'starts_later', 'expired'] as const;
export const ContractValidityFilterSchema = z.enum(CONTRACT_VALIDITY_FILTERS, { error: 'Selecione a vigência' });
export type ContractValidityFilter = z.infer<typeof ContractValidityFilterSchema>;
export const CONTRACT_VALIDITY_FILTER_LABELS: Record<ContractValidityFilter, string> = {
  in_force: 'Vigentes hoje',
  expiring: 'Vencem em até 30 dias',
  starts_later: 'Ainda não começaram',
  expired: 'Vigência terminada',
};
/** "Vence em até 30 dias": do dia de hoje ao trigésimo dia seguinte. */
export const CONTRACT_EXPIRING_DAYS = 30;

/** (0.89.0) `POST /company-contracts/search`: o texto (empresa, CNPJ ou número) fica fora da URL. */
export const CompanyContractSearchRequestSchema = CompanyContractListQuerySchema.extend({
  q: searchText(100).optional(),
  validity: ContractValidityFilterSchema.optional(),
}).meta({ id: 'CompanyContractSearchRequest' });
export type CompanyContractSearchRequest = z.input<typeof CompanyContractSearchRequestSchema>;
export type CompanyContractSearchRequestParsed = z.output<typeof CompanyContractSearchRequestSchema>;

/** (0.89.0) `GET /company-contracts/summary?unitId=`: os quatro números do topo, no alcance de quem lê. */
export const CompaniesSummarySchema = z
  .object({
    activeCompanies: z.number().int().min(0),
    contractsInForce: z.number().int().min(0),
    contractsExpiring: z.number().int().min(0),
    /** Nulo para quem não importa contratos. */
    importsToReview: z.number().int().min(0).nullable(),
  })
  .meta({ id: 'CompaniesSummary' });
export type CompaniesSummary = z.infer<typeof CompaniesSummarySchema>;
export const CompaniesSummaryQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }).optional() });
export type CompaniesSummaryQuery = z.infer<typeof CompaniesSummaryQuerySchema>;

/** (0.89.0) O histórico da empresa ou do contrato: o que foi feito, quando e por quem, sem os valores. */
export const CompanyHistorySchema = z
  .object({
    items: z.array(
      z.object({
        id: UuidSchema,
        at: IsoDateTimeSchema,
        /** Texto pronto ("Contrato de empresa ativado"). */
        action: z.string(),
        /** O contrato do evento, quando for de um. */
        contractNumber: z.number().int().min(1).nullable(),
        userName: z.string().nullable(),
      }),
    ),
  })
  .meta({ id: 'CompanyHistory' });
export type CompanyHistory = z.infer<typeof CompanyHistorySchema>;

export const CompanyContractPriceInputSchema = z
  .object({
    itemKind: ContractItemKindSchema,
    itemId: z.uuid({ error: 'Selecione o item' }),
    price: MoneySchema.refine((v) => Number(v) > 0, 'O preço precisa ser maior que zero'),
  })
  .meta({ id: 'CompanyContractPriceInput' });
export type CompanyContractPriceInput = z.input<typeof CompanyContractPriceInputSchema>;

const PricesInputSchema = z
  .array(CompanyContractPriceInputSchema)
  .max(MAX_CONTRACT_PRICES, `Use no máximo ${MAX_CONTRACT_PRICES} itens`)
  .refine((items) => hasNoDuplicates(items.map((i) => `${i.itemKind}:${i.itemId}`)), 'Cada item entra uma vez só');

const contractInputFields = {
  unitId: z.uuid({ error: 'Selecione a unidade responsável' }),
  startsOn: IsoDateSchema,
  endsOn: IsoDateSchema.nullable(),
  paymentTermDays: z
    .number({ error: 'Informe o prazo em dias' })
    .int('Use um número inteiro de dias')
    .min(0, 'O prazo vai de 0 a 180 dias')
    .max(MAX_CONTRACT_PAYMENT_TERM_DAYS, 'O prazo vai de 0 a 180 dias'),
  installments: z
    .number({ error: 'Informe as parcelas' })
    .int('Use um número inteiro de parcelas')
    .min(1, 'De 1 a 12 parcelas')
    .max(MAX_CONTRACT_INSTALLMENTS, 'De 1 a 12 parcelas'),
  lateFinePercent: PercentSchema.refine(
    (v) => Number(v) <= MAX_CONTRACT_LATE_FINE_PERCENT,
    `A multa vai de 0 a ${MAX_CONTRACT_LATE_FINE_PERCENT} %`,
  ),
  lateInterestPercent: PercentSchema.refine(
    (v) => Number(v) <= MAX_CONTRACT_LATE_INTEREST_PERCENT,
    `Os juros vão de 0 a ${MAX_CONTRACT_LATE_INTEREST_PERCENT} % ao mês`,
  ),
  modality: CompanyContractModalitySchema,
  notes: nullableFormField(cleanMultilineText(1, 1000)),
  prices: PricesInputSchema,
  /** (0.89.0) Unidades atendidas. Ausente ou vazia = só a responsável, que sempre atende. */
  unitIds: z.array(z.uuid({ error: 'Selecione a unidade' })).max(50),
  /** (0.89.0) As demais condições. */
  terms: ContractTermsInputSchema,
  /** (0.89.0) A tabela completa, com pacote e preço por unidade. Substitui `prices`; não envie os dois. */
  priceItems: ContractPriceItemsInputSchema,
};
const ONE_PRICE_LIST = { message: 'Envie só uma lista de preços', path: ['priceItems'] };
const onePriceList = (v: { prices?: readonly unknown[]; priceItems?: readonly unknown[] }): boolean =>
  !(v.priceItems !== undefined && (v.prices?.length ?? 0) > 0);

const endsAfterStart = (v: { startsOn?: string; endsOn?: string | null }): boolean =>
  typeof v.startsOn !== 'string' || typeof v.endsOn !== 'string' || v.startsOn <= v.endsOn;
const END_BEFORE_START = { message: 'O fim da vigência deve ser igual ou posterior ao início', path: ['endsOn'] };

/** Contrato novo nasce rascunho. Ativar exige ao menos um preço e a empresa ativa. */
export const CompanyContractCreateRequestSchema = z
  .object({
    companyId: z.uuid({ error: 'Selecione a empresa' }),
    unitId: contractInputFields.unitId,
    startsOn: contractInputFields.startsOn,
    endsOn: contractInputFields.endsOn.default(null),
    paymentTermDays: contractInputFields.paymentTermDays,
    installments: contractInputFields.installments.default(1),
    lateFinePercent: contractInputFields.lateFinePercent.default('0'),
    lateInterestPercent: contractInputFields.lateInterestPercent.default('0'),
    modality: contractInputFields.modality.default('prepaid'),
    notes: contractInputFields.notes.default(null),
    prices: contractInputFields.prices.default([]),
    unitIds: contractInputFields.unitIds.optional(),
    terms: contractInputFields.terms.optional(),
    priceItems: contractInputFields.priceItems.optional(),
  })
  .refine(endsAfterStart, END_BEFORE_START)
  .refine(onePriceList, ONE_PRICE_LIST)
  .meta({ id: 'CompanyContractCreateRequest' });
export type CompanyContractCreateRequest = z.input<typeof CompanyContractCreateRequestSchema>;

/**
 * Só o rascunho muda (`contract.invalid_transition`). A empresa não muda (crie outro contrato);
 * `prices`, quando vem, substitui a lista inteira.
 */
export const CompanyContractUpdateRequestSchema = z
  .object({
    version: VersionSchema,
    unitId: contractInputFields.unitId.optional(),
    startsOn: contractInputFields.startsOn.optional(),
    endsOn: contractInputFields.endsOn.optional(),
    paymentTermDays: contractInputFields.paymentTermDays.optional(),
    installments: contractInputFields.installments.optional(),
    lateFinePercent: contractInputFields.lateFinePercent.optional(),
    lateInterestPercent: contractInputFields.lateInterestPercent.optional(),
    modality: contractInputFields.modality.optional(),
    notes: contractInputFields.notes.optional(),
    prices: contractInputFields.prices.optional(),
    unitIds: contractInputFields.unitIds.optional(),
    terms: contractInputFields.terms.optional(),
    priceItems: contractInputFields.priceItems.optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), 'Informe ao menos um campo')
  .refine(endsAfterStart, END_BEFORE_START)
  .refine(onePriceList, ONE_PRICE_LIST)
  .meta({ id: 'CompanyContractUpdateRequest' });
export type CompanyContractUpdateRequest = z.input<typeof CompanyContractUpdateRequestSchema>;

/** Encerrar ou cancelar: com o motivo. */
export const CompanyContractReasonRequestSchema = z
  .object({ version: VersionSchema, reason: cleanMultilineText(3, 500) })
  .meta({ id: 'CompanyContractReasonRequest' });
export type CompanyContractReasonRequest = z.input<typeof CompanyContractReasonRequestSchema>;
