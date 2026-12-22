import { z } from 'zod';
import { CnpjValueSchema, PhoneNumberSchema } from './br.js';
import {
  cleanText,
  EmailSchema,
  IsoDateTimeSchema,
  PersonStampSchema,
  ReasonStampSchema,
  UuidSchema,
} from './common.js';
import { MoneyValueSchema } from './money.js';
import {
  type PackageTermDocumentStatus,
  PackagePartiesRequestSchema,
  PackageTermDocumentStatusSchema,
} from './package-parties.js';
import { GuardianRelationshipSchema, IsoDateSchema } from './patients.js';
import { PaymentMethodSchema, SaleStatusSchema } from './sales.js';

/*
 * ADR-0065 (0.87.0): o termo do pacote preenchido pelo cadastro e pela contratação.
 * Uma montagem só, no servidor, para o orçamento, Vendas e Caixa, Pacotes vendidos e /pacotes/termo. Na tela, CPF e
 * contato saem mascarados; o CPF completo só sai na impressão da venda confirmada, que fica na auditoria.
 */

// ---------------------------------------------------------------- pendências

/** O lugar que resolve a pendência: a tela abre só ele e volta ao mesmo termo. */
export const PACKAGE_TERM_TARGETS = ['parties', 'person', 'payment', 'settings', 'unit', 'package'] as const;
export const PackageTermTargetSchema = z.enum(PACKAGE_TERM_TARGETS);
export type PackageTermTarget = z.infer<typeof PackageTermTargetSchema>;

export const PACKAGE_TERM_PENDENCIES = {
  sale_not_confirmed: 'A venda ainda não foi confirmada. Esta é só uma prévia',
  sale_cancelled: 'A venda foi cancelada',
  package_cancelled: 'Este pacote foi cancelado',
  package_doses_cancelled: 'Parte das doses foi cancelada depois da venda. O termo mostra o que foi contratado',
  contractor_missing: 'Falta escolher quem contrata',
  contractor_inactive: 'O cadastro do contratante está inativo',
  contractor_minor: 'O contratante é menor de idade. Escolha o representante legal ou outra pessoa',
  contractor_represented: 'O beneficiário tem representante legal. Escolha quem contrata por ele',
  contractor_document_missing: 'Falta o CPF do contratante',
  contractor_contact_missing: 'Falta o WhatsApp ou o e-mail do contratante',
  beneficiary_birth_date_missing: 'Falta a data de nascimento do beneficiário',
  legal_representative_missing: 'Falta o representante legal do beneficiário',
  legal_representative_invalid: 'O vínculo do representante legal escolhido não vale mais. Escolha outra pessoa',
  financial_guardian_inactive: 'O cadastro do responsável financeiro está inativo',
  financial_guardian_minor: 'O responsável financeiro é menor de idade. Escolha outra pessoa',
  financial_guardian_document_missing: 'Falta o CPF do responsável financeiro',
  financial_guardian_contact_missing: 'Falta o WhatsApp ou o e-mail do responsável financeiro',
  signers_same_contact: 'Dois convites iriam para o mesmo contato. Cada pessoa assina pelo próprio contato',
  clinic_representative_missing: 'Falta o representante da clínica nesta unidade',
  unit_contact_missing: 'Falta o contato da unidade',
  unit_address_missing: 'Falta o endereço da unidade',
  package_end_missing: 'O pacote foi vendido sem data final de uso, e o termo exige uma',
  payment_missing: 'Falta registrar o pagamento da venda',
} as const;
export type PackageTermPendencyCode = keyof typeof PACKAGE_TERM_PENDENCIES;
const PENDENCY_CODES = Object.keys(PACKAGE_TERM_PENDENCIES) as [PackageTermPendencyCode, ...PackageTermPendencyCode[]];

export const PackageTermPendencySchema = z
  .object({
    code: z.enum(PENDENCY_CODES),
    label: z.string(),
    target: PackageTermTargetSchema.nullable(),
    /** O cadastro a abrir quando o alvo é uma pessoa. */
    personId: UuidSchema.nullable(),
    /**
     * `print`: sem isto a impressão sai marcada como prévia. `send`: só impede o envio para assinatura (contato, por
     * exemplo). Nenhuma impede salvar a ficha nem a venda.
     */
    blocks: z.enum(['print', 'send']),
  })
  .meta({ id: 'PackageTermPendency' });
export type PackageTermPendency = z.infer<typeof PackageTermPendencySchema>;

// ---------------------------------------------------------------- a prévia do termo

const PartySchema = z.object({
  personId: UuidSchema,
  name: z.string(),
  /** CPF (ou documento estrangeiro) mascarado. Nulo = sem documento no cadastro. */
  document: z.string().nullable(),
});
export const PackageTermPartySchema = PartySchema.meta({ id: 'PackageTermParty' });
export type PackageTermParty = z.infer<typeof PackageTermPartySchema>;

export const PackageTermLineSchema = z
  .object({
    vaccineName: z.string(),
    doses: z.number().int().min(1),
    unitPrice: MoneyValueSchema,
    subtotal: MoneyValueSchema,
  })
  .meta({ id: 'PackageTermLine' });
export type PackageTermLine = z.infer<typeof PackageTermLineSchema>;

export const PackageTermPaymentSchema = z.object({
  method: PaymentMethodSchema,
  amount: MoneyValueSchema,
  installments: z.number().int().min(1),
  installmentAmount: MoneyValueSchema,
  /** Só quando difere das outras: a primeira parcela leva os centavos que sobram. */
  firstInstallmentAmount: MoneyValueSchema.nullable(),
  paidOn: IsoDateSchema,
});

/** Os dados do resumo. É o mesmo formato na prévia (mascarada) e no documento impresso ou enviado. */
export const PackageTermContentSchema = z
  .object({
    /** Nulo enquanto a venda não é confirmada: o número nunca é inventado. */
    saleNumber: z.number().int().nullable(),
    saleDate: IsoDateSchema.nullable(),
    unit: z.object({
      name: z.string(),
      corporateName: z.string(),
      cnpj: CnpjValueSchema,
      address: z.string().nullable(),
      contact: z.string().nullable(),
    }),
    contractor: PartySchema.nullable(),
    /** Só quando o pagador é outra pessoa. */
    payerIfDifferent: z.string().nullable(),
    /** Exatamente um devedor (cláusula 9). */
    debtor: z.enum(['contractor', 'financial_guardian']),
    financialGuardian: PartySchema.nullable(),
    beneficiary: z.object({ personId: UuidSchema, name: z.string(), birthDate: IsoDateSchema.nullable() }),
    legalRepresentative: z
      .object({ personId: UuidSchema, name: z.string(), relationship: GuardianRelationshipSchema.nullable() })
      .nullable(),
    packageName: z.string(),
    units: z.array(z.string()),
    startsOn: IsoDateSchema.nullable(),
    endsOn: IsoDateSchema.nullable(),
    lines: z.array(PackageTermLineSchema),
    total: MoneyValueSchema,
    payments: z.array(PackageTermPaymentSchema),
    /** A venda tem outros itens: o pagamento acima é o da venda inteira. */
    paymentSharedWithSale: MoneyValueSchema.nullable(),
    clinicRepresentative: z.object({ name: z.string(), role: z.string() }).nullable(),
    termVersion: z.number().int().min(1),
    /** O texto publicado é o do modelo oficial, sem mudança de palavra. */
    officialModel: z.boolean(),
    /** O texto do termo vendido, já com os campos preenchidos. */
    body: z.string(),
  })
  .meta({ id: 'PackageTermContent' });
export type PackageTermContent = z.infer<typeof PackageTermContentSchema>;

// ---------------------------------------------------------------- assinaturas

export const PACKAGE_TERM_SIGNER_ROLES = ['contractor', 'clinic', 'financial_guardian'] as const;
export const PackageTermSignerRoleSchema = z.enum(PACKAGE_TERM_SIGNER_ROLES);
export type PackageTermSignerRole = z.infer<typeof PackageTermSignerRoleSchema>;
export const PACKAGE_TERM_SIGNER_ROLE_LABELS: Record<PackageTermSignerRole, string> = {
  contractor: 'Contratante',
  clinic: 'Representante da clínica',
  financial_guardian: 'Responsável financeiro',
};
export const PackageTermSignerSchema = z
  .object({
    role: PackageTermSignerRoleSchema,
    name: z.string(),
    channel: z.enum(['whatsapp', 'email']).nullable(),
    /** Destino mascarado do convite. Nulo = falta o contato. */
    destination: z.string().nullable(),
    signedAt: IsoDateTimeSchema.nullable(),
  })
  .meta({ id: 'PackageTermSigner' });
export type PackageTermSigner = z.infer<typeof PackageTermSignerSchema>;

export const PackageTermDocumentSchema = z
  .object({
    id: UuidSchema,
    status: PackageTermDocumentStatusSchema,
    sent: PersonStampSchema,
    signedAt: IsoDateTimeSchema.nullable(),
    cancelled: ReasonStampSchema.nullable(),
    signers: z.array(PackageTermSignerSchema),
    /** SHA-256 do documento guardado, com um valor aleatório dele: prova que o original não mudou. */
    sha256: z.string().length(64),
    /** O que mudou no cadastro ou na contratação depois do envio (o documento guardado não muda). */
    changedSince: z.array(z.string()),
  })
  .meta({ id: 'PackageTermDocument' });
export type PackageTermDocument = z.infer<typeof PackageTermDocumentSchema>;

/** `GET /sales/:id/items/:itemId/term` (`sales.read` na unidade da venda). */
export const PackageTermViewSchema = z
  .object({
    saleId: UuidSchema,
    saleItemId: UuidSchema,
    saleStatus: SaleStatusSchema,
    saleVersion: z.number().int().min(1),
    unitId: UuidSchema,
    payer: z.object({ personId: UuidSchema, name: z.string() }).nullable(),
    /** Versão das escolhas gravadas; 0 = nada escolhido ainda. */
    partiesVersion: z.number().int().min(0),
    parties: z.object({
      contractorPersonId: UuidSchema.nullable(),
      legalRepresentativePersonId: UuidSchema.nullable(),
      debtAssumedByPersonId: UuidSchema.nullable(),
    }),
    /** O documento que vale agora: a prévia, ou o conteúdo guardado do que foi enviado ou assinado. */
    content: PackageTermContentSchema,
    /** Com documento enviado ou assinado, só o que foi cancelado depois. */
    pendencies: z.array(PackageTermPendencySchema),
    /** O que mudou no cadastro desde a última conferência das escolhas. */
    changedSinceReview: z.array(z.string()),
    /** Quem vai assinar, com o destino mascarado, para a conferência antes do envio. */
    signers: z.array(PackageTermSignerSchema),
    /** Resumo do que está na tela: o envio recusa se algo mudou depois da leitura. */
    fingerprint: z.string(),
    document: PackageTermDocumentSchema.nullable(),
    /** Envios cancelados antes, do mais novo para o mais antigo. */
    history: z.array(PackageTermDocumentSchema),
    /** Situação do provedor de assinatura eletrônica nesta instalação. */
    signature: z.enum(['available', 'simulated', 'unavailable']),
    canWrite: z.boolean(),
  })
  .meta({ id: 'PackageTermView' });
export type PackageTermView = z.infer<typeof PackageTermViewSchema>;

/**
 * `PUT /sales/:id/items/:itemId/parties` (`sales.write` na unidade): grava as escolhas de um pacote, no rascunho ou na
 * venda confirmada. Também serve para conferir de novo um dado que mudou. Com documento enviado ou assinado, recusa.
 */
export const PackagePartiesUpdateRequestSchema = z
  .object({ parties: PackagePartiesRequestSchema, version: z.number().int().min(0) })
  .meta({ id: 'PackagePartiesUpdateRequest' });
export type PackagePartiesUpdateRequest = z.input<typeof PackagePartiesUpdateRequestSchema>;
export type PackagePartiesUpdateInput = z.output<typeof PackagePartiesUpdateRequestSchema>;

/**
 * `POST /sales/:id/items/:itemId/term/print`: o documento para o papel. Da venda confirmada, com o CPF completo; do
 * orçamento, a prévia mascarada. `documentId` reimprime um documento guardado, igual ao original.
 */
export const PackageTermPrintRequestSchema = z
  .object({ documentId: UuidSchema.nullable().default(null) })
  .meta({ id: 'PackageTermPrintRequest' });
export type PackageTermPrintRequest = z.input<typeof PackageTermPrintRequestSchema>;
export const PackageTermPrintSchema = z
  .object({
    content: PackageTermContentSchema,
    /** `draft`: orçamento. `incomplete`: venda confirmada com pendência. `original`: pronto, enviado ou assinado. */
    kind: z.enum(['draft', 'incomplete', 'original']),
    status: PackageTermDocumentStatusSchema.nullable(),
    sha256: z.string().nullable(),
    signers: z.array(PackageTermSignerSchema),
  })
  .meta({ id: 'PackageTermPrint' });
export type PackageTermPrint = z.infer<typeof PackageTermPrintSchema>;

/** `POST /sales/:id/items/:itemId/term/send` (`Idempotency-Key`). */
export const PackageTermSendRequestSchema = z
  .object({ fingerprint: z.string().min(1).max(128) })
  .meta({ id: 'PackageTermSendRequest' });
export type PackageTermSendRequest = z.input<typeof PackageTermSendRequestSchema>;

/** `POST /sales/:id/items/:itemId/term/cancel`: invalida os convites e guarda as evidências. O assinado não se cancela. */
export const PackageTermCancelRequestSchema = z
  .object({ documentId: UuidSchema, reason: cleanText(3, 300) })
  .meta({ id: 'PackageTermCancelRequest' });
export type PackageTermCancelRequest = z.input<typeof PackageTermCancelRequestSchema>;

// ---------------------------------------------------------------- "Ver pacotes e termos"

export const PACKAGE_CONTRACT_ROLES = ['beneficiary', 'contractor', 'payer', 'financial_guardian'] as const;
export const PACKAGE_CONTRACT_ROLE_LABELS: Record<(typeof PACKAGE_CONTRACT_ROLES)[number], string> = {
  beneficiary: 'Beneficiário',
  contractor: 'Contratante',
  payer: 'Pagador',
  financial_guardian: 'Responsável financeiro',
};
export const PackageContractRowSchema = z
  .object({
    saleId: UuidSchema,
    saleItemId: UuidSchema,
    saleNumber: z.number().int().nullable(),
    saleStatus: SaleStatusSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    packageName: z.string(),
    beneficiaryName: z.string(),
    /** O papel desta pessoa em cada contratação. */
    roles: z.array(z.enum(PACKAGE_CONTRACT_ROLES)),
    /** A confirmação da venda ou, no orçamento, a criação. */
    date: IsoDateSchema,
    total: MoneyValueSchema,
    term: PackageTermDocumentStatusSchema.nullable(),
  })
  .meta({ id: 'PackageContractRow' });
export type PackageContractRow = z.infer<typeof PackageContractRowSchema>;
export const PACKAGE_CONTRACTS_MAX = 100;
/** `GET /patients/:id/package-contracts`: só as vendas das unidades em que a pessoa da sessão tem `sales.read`. */
export const PackageContractListSchema = z
  .object({ items: z.array(PackageContractRowSchema), truncated: z.boolean() })
  .meta({ id: 'PackageContractList' });
export type PackageContractList = z.infer<typeof PackageContractListSchema>;

// ---------------------------------------------------------------- dados da unidade no termo

/** `GET /package-term-settings` e `PUT /package-term-settings/:unitId` (`packages.manage`, rede). */
export const PackageTermUnitSettingsSchema = z
  .object({
    unitId: UuidSchema,
    unitName: z.string(),
    corporateName: z.string(),
    cnpj: CnpjValueSchema,
    address: z.string().nullable(),
    representative: z
      .object({ userId: UuidSchema, name: z.string(), role: z.string(), active: z.boolean() })
      .nullable(),
    contactPhone: z.string().nullable(),
    contactEmail: z.string().nullable(),
    /** 0 = ainda não preenchido. */
    version: z.number().int().min(0),
    /** Pessoas da equipe com acesso à unidade, para escolher o representante. */
    candidates: z.array(z.object({ userId: UuidSchema, name: z.string() })),
  })
  .meta({ id: 'PackageTermUnitSettings' });
export type PackageTermUnitSettings = z.infer<typeof PackageTermUnitSettingsSchema>;
export const PackageTermSettingsSchema = z
  .object({ units: z.array(PackageTermUnitSettingsSchema) })
  .meta({ id: 'PackageTermSettings' });
export type PackageTermSettings = z.infer<typeof PackageTermSettingsSchema>;

export const PackageTermUnitSettingsRequestSchema = z
  .object({
    representativeUserId: z.uuid({ error: 'Escolha o representante da clínica' }).nullable(),
    representativeRole: cleanText(2, 80).nullable(),
    contactPhone: PhoneNumberSchema.nullable(),
    contactEmail: EmailSchema.nullable(),
    version: z.number().int().min(0),
  })
  .superRefine((v, ctx) => {
    if (v.representativeUserId && !v.representativeRole) {
      ctx.addIssue({ code: 'custom', path: ['representativeRole'], message: 'Informe a função do representante' });
    }
    if (!v.representativeUserId && v.representativeRole) {
      ctx.addIssue({ code: 'custom', path: ['representativeUserId'], message: 'Escolha o representante da clínica' });
    }
  })
  .meta({ id: 'PackageTermUnitSettingsRequest' });
export type PackageTermUnitSettingsRequest = z.input<typeof PackageTermUnitSettingsRequestSchema>;
export type PackageTermUnitSettingsInput = z.output<typeof PackageTermUnitSettingsRequestSchema>;

/** Com convite enviado ou termo assinado, as escolhas não mudam sem antes cancelar o envio. */
export const partiesLocked = (status: PackageTermDocumentStatus | null | undefined): boolean =>
  status === 'sent' || status === 'signed';
