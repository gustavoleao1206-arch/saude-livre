import { z } from 'zod';
import { CnpjValueSchema, formatCep, formatCnpj, isValidCnpj, normalizeCnpj } from './br.js';
import {
  cleanMultilineText,
  CursorQuerySchema,
  IsoDateTimeSchema,
  pageOf,
  PersonStampSchema,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { CompanyContractStatusSchema } from './companies.js';
import {
  CONTRACT_KIND_LABELS,
  CONTRACT_PAYER_LABELS,
  CONTRACT_PAYMENT_METHOD_LABELS,
  CONTRACT_RENEWAL_LABELS,
  CONTRACT_TERM_EVENT_LABELS,
  ContractPartyRoleSchema,
  ContractPriceChangeKindSchema,
  ContractPriceKindSchema,
  MAX_CONTRACT_PRICE_ITEMS,
} from './company-terms.js';
import { MoneyValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';

/*
 * (0.89.0, ADR-0067) A importação do contrato em PDF: os arquivos, a leitura em segundo plano, a revisão com a origem de
 * cada campo e a confirmação numa transação só. Tudo com `companies.manage` (rede). O texto do PDF é dado, nunca instrução.
 */

// ---------------------------------------------------------------- arquivos

export const CONTRACT_DOCUMENT_TYPE = 'application/pdf';
/** Um contrato escaneado passa fácil dos 5 MB das notas. */
export const CONTRACT_DOCUMENT_MAX_BYTES = 15 * 1024 * 1024;
export const CONTRACT_IMPORT_MAX_DOCUMENTS = 8;
export const CONTRACT_DOCUMENT_MAX_PAGES = 80;
/** O nome vai neste cabeçalho, com `encodeURIComponent`, nunca na URL. */
export const CONTRACT_DOCUMENT_NAME_HEADER = 'x-file-name';

export const CONTRACT_DOCUMENT_KINDS = ['contract', 'price_table', 'amendment', 'other'] as const;
export const ContractDocumentKindSchema = z.enum(CONTRACT_DOCUMENT_KINDS, { error: 'Selecione o tipo do documento' });
export type ContractDocumentKind = z.infer<typeof ContractDocumentKindSchema>;
export const CONTRACT_DOCUMENT_KIND_LABELS: Record<ContractDocumentKind, string> = {
  contract: 'Contrato',
  price_table: 'Tabela de preços',
  amendment: 'Aditivo',
  other: 'Outro anexo',
};

export const CONTRACT_DOCUMENT_STATUSES = ['queued', 'reading', 'read', 'failed'] as const;
export const ContractDocumentStatusSchema = z.enum(CONTRACT_DOCUMENT_STATUSES);
export type ContractDocumentStatus = z.infer<typeof ContractDocumentStatusSchema>;

export const CONTRACT_DOCUMENT_PROBLEMS = [
  'password',
  'damaged',
  'without_text',
  'ocr_disabled',
  'ocr_unavailable',
  'illegible',
  'pages_not_read',
  'too_many_pages',
  'interrupted',
] as const;
export const ContractDocumentProblemSchema = z.enum(CONTRACT_DOCUMENT_PROBLEMS);
export type ContractDocumentProblem = z.infer<typeof ContractDocumentProblemSchema>;
/** O que houve e o que fazer, em português simples. */
export const CONTRACT_DOCUMENT_PROBLEM_LABELS: Record<ContractDocumentProblem, string> = {
  password: 'O PDF pede senha para abrir. Salve uma cópia sem senha e envie no lugar deste.',
  damaged: 'O arquivo não abriu: está incompleto ou com defeito. Baixe de novo e envie no lugar deste.',
  without_text: 'O PDF abriu, mas não tem texto nem imagem que dê para ler. Envie outra cópia ou preencha à mão.',
  ocr_disabled:
    'Há páginas escaneadas, e a leitura de imagem está desligada no sistema. Preencha à mão, com o PDF ao lado, ou envie o PDF digital.',
  ocr_unavailable: 'A leitura das páginas escaneadas falhou. Tente ler de novo ou preencha à mão.',
  illegible: 'A imagem está ruim demais para ler. Envie uma cópia mais nítida ou preencha à mão.',
  pages_not_read: 'Algumas páginas não foram lidas. Confira os campos com o PDF ao lado.',
  too_many_pages: `Só as primeiras ${String(CONTRACT_DOCUMENT_MAX_PAGES)} páginas foram lidas. Envie o restante em outro arquivo.`,
  interrupted: 'A leitura parou no meio. Clique em “Tentar de novo”.',
};

export const ContractDocumentSchema = z
  .object({
    id: UuidSchema,
    kind: ContractDocumentKindSchema,
    fileName: z.string(),
    sizeBytes: z.number().int().min(1),
    status: ContractDocumentStatusSchema,
    /** Total de páginas; 0 enquanto o arquivo não abriu. */
    pages: z.number().int().min(0),
    pagesRead: z.number().int().min(0),
    /** Páginas lidas pelo reconhecimento de imagem. */
    pagesFromImage: z.number().int().min(0),
    problem: ContractDocumentProblemSchema.nullable(),
    amendmentId: UuidSchema.nullable(),
    uploaded: PersonStampSchema,
  })
  .meta({ id: 'ContractDocument' });
export type ContractDocument = z.infer<typeof ContractDocumentSchema>;

/** `GET /company-contracts/:id/documents` e `GET /client-companies/:id/documents`: só os dados do arquivo, não o conteúdo. */
export const ContractDocumentListSchema = z
  .object({
    items: z.array(
      z.object({
        document: ContractDocumentSchema,
        contractId: UuidSchema,
        contractNumber: z.number().int().min(1),
        importId: UuidSchema,
      }),
    ),
    /** Abrir o PDF pede `companies.manage`: o contrato traz dados pessoais de quem assina. */
    canOpen: z.boolean(),
  })
  .meta({ id: 'ContractDocumentList' });
export type ContractDocumentList = z.infer<typeof ContractDocumentListSchema>;

// ---------------------------------------------------------------- a origem de um campo

/** Uma caixa na página, de 0 a 1 em relação à largura e à altura. */
export const PageBoxSchema = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
export type PageBox = z.infer<typeof PageBoxSchema>;

export const ImportSourceSchema = z
  .object({
    documentId: UuidSchema,
    page: z.number().int().min(1),
    /** O trecho lido, com CPF mascarado. */
    quote: z.string(),
    boxes: z.array(PageBoxSchema),
  })
  .meta({ id: 'ImportSource' });
export type ImportSource = z.infer<typeof ImportSourceSchema>;

// ---------------------------------------------------------------- campos

export const IMPORT_FIELD_GROUPS = ['company', 'contract', 'commercial', 'prices'] as const;
export type ImportFieldGroup = (typeof IMPORT_FIELD_GROUPS)[number];
export const IMPORT_FIELD_GROUP_LABELS: Record<ImportFieldGroup, string> = {
  company: 'Empresa conveniada',
  contract: 'Contrato',
  commercial: 'Condições comerciais',
  prices: 'Preços',
};

export type ImportFieldType =
  | 'text'
  | 'multiline'
  | 'cnpj'
  | 'cep'
  | 'uf'
  | 'email'
  | 'phone'
  | 'date'
  | 'integer'
  | 'percent'
  | 'boolean'
  | 'choice'
  | 'unit'
  | 'units'
  | 'user';

interface FieldInfo {
  readonly group: ImportFieldGroup;
  readonly label: string;
  readonly type: ImportFieldType;
  /** Largura no formulário: metade ou a linha inteira. */
  readonly wide?: true;
  readonly options?: Readonly<Record<string, string>>;
  readonly suffix?: string;
  readonly hint?: string;
}
const field = <T extends FieldInfo>(info: T): T => info;

/** Os campos da revisão, na ordem da tela. O valor de cada um viaja como texto (datas AAAA-MM-DD, percentuais "2.00"). */
export const IMPORT_FIELDS = {
  cnpj: field({ group: 'company', label: 'CNPJ', type: 'cnpj' }),
  corporateName: field({ group: 'company', label: 'Razão social', type: 'text', wide: true }),
  tradeName: field({ group: 'company', label: 'Nome fantasia', type: 'text' }),
  stateRegistration: field({ group: 'company', label: 'Inscrição estadual', type: 'text' }),
  municipalRegistration: field({ group: 'company', label: 'Inscrição municipal', type: 'text' }),
  billingEmail: field({ group: 'company', label: 'E-mail de cobrança', type: 'email' }),
  postalCode: field({ group: 'company', label: 'CEP', type: 'cep' }),
  street: field({ group: 'company', label: 'Logradouro', type: 'text', wide: true }),
  number: field({ group: 'company', label: 'Número', type: 'text' }),
  complement: field({ group: 'company', label: 'Complemento', type: 'text' }),
  district: field({ group: 'company', label: 'Bairro', type: 'text' }),
  city: field({ group: 'company', label: 'Cidade', type: 'text' }),
  uf: field({ group: 'company', label: 'UF', type: 'uf' }),
  representativeName: field({ group: 'company', label: 'Representante legal', type: 'text' }),
  representativeRole: field({ group: 'company', label: 'Cargo do representante', type: 'text' }),
  contactName: field({ group: 'company', label: 'Contato operacional', type: 'text' }),
  contactEmail: field({ group: 'company', label: 'E-mail do contato', type: 'email' }),
  contactPhone: field({ group: 'company', label: 'Telefone do contato', type: 'phone' }),

  externalNumber: field({ group: 'contract', label: 'Número no contrato', type: 'text' }),
  kind: field({ group: 'contract', label: 'Tipo', type: 'choice', options: CONTRACT_KIND_LABELS }),
  object: field({ group: 'contract', label: 'Objeto', type: 'multiline', wide: true }),
  signedOn: field({ group: 'contract', label: 'Assinatura', type: 'date' }),
  startsOn: field({ group: 'contract', label: 'Início', type: 'date' }),
  endsOn: field({ group: 'contract', label: 'Fim', type: 'date' }),
  indefinite: field({ group: 'contract', label: 'Prazo indeterminado', type: 'boolean' }),
  unitId: field({ group: 'contract', label: 'Unidade responsável', type: 'unit' }),
  unitIds: field({ group: 'contract', label: 'Unidades atendidas', type: 'units', wide: true }),
  beneficiaries: field({ group: 'contract', label: 'Beneficiários', type: 'multiline', wide: true }),
  eligibility: field({ group: 'contract', label: 'Condições de elegibilidade', type: 'multiline', wide: true }),
  notes: field({ group: 'contract', label: 'Observações', type: 'multiline', wide: true }),

  payer: field({ group: 'commercial', label: 'Quem paga', type: 'choice', options: CONTRACT_PAYER_LABELS }),
  receivingUnitId: field({ group: 'commercial', label: 'Quem recebe', type: 'unit' }),
  paymentMethod: field({
    group: 'commercial',
    label: 'Forma de pagamento',
    type: 'choice',
    options: CONTRACT_PAYMENT_METHOD_LABELS,
  }),
  paymentTermDays: field({ group: 'commercial', label: 'Prazo de pagamento', type: 'integer', suffix: 'dias' }),
  paymentTermEvent: field({
    group: 'commercial',
    label: 'O prazo conta a partir de',
    type: 'choice',
    options: CONTRACT_TERM_EVENT_LABELS,
  }),
  installments: field({ group: 'commercial', label: 'Parcelas', type: 'integer' }),
  lateFinePercent: field({ group: 'commercial', label: 'Multa por atraso', type: 'percent', suffix: '%' }),
  lateInterestPercent: field({ group: 'commercial', label: 'Juros ao mês', type: 'percent', suffix: '%' }),
  discountNotes: field({ group: 'commercial', label: 'Descontos previstos', type: 'multiline', wide: true }),
  adjustmentIndex: field({ group: 'commercial', label: 'Índice de reajuste', type: 'text' }),
  adjustmentMonths: field({ group: 'commercial', label: 'Reajuste a cada', type: 'integer', suffix: 'meses' }),
  nextAdjustmentOn: field({ group: 'commercial', label: 'Próximo reajuste', type: 'date' }),
  renewal: field({ group: 'commercial', label: 'Renovação', type: 'choice', options: CONTRACT_RENEWAL_LABELS }),
  renewalNoticeDays: field({
    group: 'commercial',
    label: 'Prazo para renovar',
    type: 'integer',
    suffix: 'dias antes do fim',
  }),
  renewalNeedsPriceTable: field({ group: 'commercial', label: 'Renovar exige tabela nova', type: 'boolean' }),
  terminationNoticeDays: field({
    group: 'commercial',
    label: 'Aviso prévio para rescindir',
    type: 'integer',
    suffix: 'dias',
  }),
  terminationNotes: field({ group: 'commercial', label: 'Rescisão', type: 'multiline', wide: true }),
  responsibleUserId: field({ group: 'commercial', label: 'Quem recebe os avisos', type: 'user' }),

  tableValidFrom: field({ group: 'prices', label: 'Tabela vale desde', type: 'date' }),
  tableValidTo: field({ group: 'prices', label: 'Tabela vale até', type: 'date' }),

  amendmentNumber: field({ group: 'contract', label: 'Número do aditivo', type: 'text' }),
  effectiveOn: field({ group: 'contract', label: 'O aditivo vale desde', type: 'date' }),
} satisfies Record<string, FieldInfo>;

export type ImportFieldKey = keyof typeof IMPORT_FIELDS;
export const IMPORT_FIELD_KEYS = Object.keys(IMPORT_FIELDS) as [ImportFieldKey, ...ImportFieldKey[]];
export const ImportFieldKeySchema = z.enum(IMPORT_FIELD_KEYS);
export const importFieldInfo = (key: ImportFieldKey): FieldInfo => IMPORT_FIELDS[key];

/**
 * O valor de um campo em texto para a tela ("2,00%", "01/01/2027", "Boleto"). `names` traz os nomes das unidades e das
 * pessoas pelo id.
 */
export function importFieldText(
  key: ImportFieldKey,
  value: string | null,
  names: Readonly<Record<string, string>> = {},
): string | null {
  if (value === null || value === '') return null;
  const info = importFieldInfo(key);
  switch (info.type) {
    case 'date':
      return value.split('-').reverse().join('/');
    case 'percent':
      return `${value.replace('.', ',')}%`;
    case 'boolean':
      return value === 'true' ? 'Sim' : 'Não';
    case 'choice':
      return info.options?.[value] ?? value;
    case 'cnpj':
      return formatCnpj(value);
    case 'cep':
      return formatCep(value);
    case 'integer':
      return info.suffix ? `${value} ${info.suffix}` : value;
    case 'unit':
    case 'user':
      return names[value] ?? null;
    case 'units':
      return value
        .split(',')
        .flatMap((id) => (names[id] ? [names[id]] : []))
        .join(', ');
    default:
      return value;
  }
}

/** De onde veio o valor que está no campo. */
export const IMPORT_ORIGINS = ['document', 'registered', 'system', 'edited', 'missing'] as const;
export const ImportOriginSchema = z.enum(IMPORT_ORIGINS);
export type ImportOrigin = z.infer<typeof ImportOriginSchema>;
export const IMPORT_ORIGIN_LABELS: Record<ImportOrigin, string> = {
  document: 'Extraído do PDF',
  registered: 'Já cadastrado',
  system: 'Padrão do sistema',
  edited: 'Corrigido por você',
  missing: 'Não localizado',
};
export const IMPORT_REVIEW_LABEL = 'Revisar';

export const ImportFieldSchema = z
  .object({
    key: ImportFieldKeySchema,
    value: z.string().nullable(),
    origin: ImportOriginSchema,
    /** Pede a decisão de uma pessoa. */
    review: z.boolean(),
    /** O motivo da revisão, em linguagem simples. */
    issue: z.string().nullable(),
    /** Impede a confirmação enquanto não for resolvido. */
    blocking: z.boolean(),
    /** O que está escrito no PDF, quando difere do valor do campo (fora da faixa, por exemplo). */
    printed: z.string().nullable(),
    /** O valor que já está no cadastro (empresa existente ou contrato do aditivo). */
    registered: z.string().nullable(),
    /** O valor lido no PDF. */
    extracted: z.string().nullable(),
    source: ImportSourceSchema.nullable(),
  })
  .meta({ id: 'ImportField' });
export type ImportField = z.infer<typeof ImportFieldSchema>;

export const ImportPriceCandidateSchema = z.object({
  itemKind: ContractPriceKindSchema,
  itemId: UuidSchema,
  name: z.string(),
});
export type ImportPriceCandidate = z.infer<typeof ImportPriceCandidateSchema>;

export const ImportPriceRowSchema = z
  .object({
    /** Estável entre as leituras: o documento e a linha, `current:…` (já na tabela) ou `new:…` (incluída à mão). */
    id: z.string(),
    itemKind: ContractPriceKindSchema.nullable(),
    itemId: UuidSchema.nullable(),
    itemName: z.string().nullable(),
    /** Alternativas do catálogo quando a descrição não basta. */
    candidates: z.array(ImportPriceCandidateSchema),
    /** Como está no PDF. */
    description: z.string().nullable(),
    unitId: UuidSchema.nullable(),
    quantity: z.number().int().min(1),
    /** Por dose ou serviço; no pacote, o total. */
    price: MoneyValueSchema.nullable(),
    listPrice: MoneyValueSchema.nullable(),
    discountPercent: z.string().nullable(),
    paymentMethod: z.string().nullable(),
    /** O preço que vale hoje no contrato (aditivo). */
    currentPrice: MoneyValueSchema.nullable(),
    /** Proposto menos atual, com sinal. */
    difference: z.string().nullable(),
    change: ContractPriceChangeKindSchema,
    origin: ImportOriginSchema,
    review: z.boolean(),
    issue: z.string().nullable(),
    blocking: z.boolean(),
    /** Deixada de fora pela pessoa (ou excluída pelo aditivo). */
    removed: z.boolean(),
    source: ImportSourceSchema.nullable(),
  })
  .meta({ id: 'ImportPriceRow' });
export type ImportPriceRow = z.infer<typeof ImportPriceRowSchema>;

/** A linha como a pessoa a deixou. */
export const ImportPriceRowInputSchema = z
  .object({
    id: z.string().min(3).max(140),
    itemKind: ContractPriceKindSchema.nullable(),
    itemId: UuidSchema.nullable(),
    description: z.string().max(300).nullable(),
    unitId: UuidSchema.nullable(),
    quantity: z.number({ error: 'Informe a quantidade' }).int().min(1).max(50),
    price: MoneyValueSchema.nullable(),
    listPrice: MoneyValueSchema.nullable(),
    discountPercent: z
      .string()
      .regex(/^\d{1,3}(\.\d{1,2})?$/)
      .nullable(),
    paymentMethod: z.string().max(120).nullable(),
    removed: z.boolean(),
  })
  .meta({ id: 'ImportPriceRowInput' });
export type ImportPriceRowInput = z.infer<typeof ImportPriceRowInputSchema>;

// ---------------------------------------------------------------- a importação

export const CONTRACT_IMPORT_KINDS = ['contract', 'amendment'] as const;
export const ContractImportKindSchema = z.enum(CONTRACT_IMPORT_KINDS);
export type ContractImportKind = z.infer<typeof ContractImportKindSchema>;

export const CONTRACT_IMPORT_STATUSES = ['reading', 'review', 'confirmed', 'discarded'] as const;
export const ContractImportStatusSchema = z.enum(CONTRACT_IMPORT_STATUSES);
export type ContractImportStatus = z.infer<typeof ContractImportStatusSchema>;
export const CONTRACT_IMPORT_STATUS_LABELS: Record<ContractImportStatus, string> = {
  reading: 'Lendo',
  review: 'A revisar',
  confirmed: 'Confirmada',
  discarded: 'Descartada',
};

export const ImportPartySchema = z
  .object({
    cnpj: CnpjValueSchema.nullable(),
    name: z.string(),
    role: ContractPartyRoleSchema,
    /** Como o contrato a chama ("CONTRATANTE"). */
    roleText: z.string().nullable(),
    /** Unidade da própria rede. */
    ours: z.boolean(),
    source: ImportSourceSchema.nullable(),
  })
  .meta({ id: 'ImportParty' });
export type ImportParty = z.infer<typeof ImportPartySchema>;

export const ImportRelatedContractSchema = z.object({
  id: UuidSchema,
  number: z.number().int().min(1),
  externalNumber: z.string().nullable(),
  startsOn: IsoDateSchema,
  endsOn: IsoDateSchema.nullable(),
  status: CompanyContractStatusSchema,
  reason: z.enum(['same_number', 'same_period']),
});
export type ImportRelatedContract = z.infer<typeof ImportRelatedContractSchema>;
export const IMPORT_RELATED_REASON_LABELS: Record<ImportRelatedContract['reason'], string> = {
  same_number: 'Mesmo número de contrato',
  same_period: 'Vigência no mesmo período',
};

const ImportCompanyMatchSchema = z.object({
  id: UuidSchema,
  cnpj: CnpjValueSchema,
  corporateName: z.string(),
  tradeName: z.string().nullable(),
  active: z.boolean(),
});

const ImportListCore = {
  id: UuidSchema,
  kind: ContractImportKindSchema,
  status: ContractImportStatusSchema,
  /** A empresa, quando já se sabe; senão, o nome do primeiro arquivo. */
  title: z.string(),
  contractNumber: z.number().int().min(1).nullable(),
  documents: z.array(ContractDocumentSchema),
  created: PersonStampSchema,
  updatedAt: IsoDateTimeSchema,
};
export const ContractImportListItemSchema = z.object(ImportListCore).meta({ id: 'ContractImportListItem' });
export type ContractImportListItem = z.infer<typeof ContractImportListItemSchema>;
export const ContractImportPageSchema = pageOf(ContractImportListItemSchema).meta({ id: 'ContractImportPage' });
export type ContractImportPage = z.infer<typeof ContractImportPageSchema>;
export const ContractImportListQuerySchema = CursorQuerySchema.extend({
  /** `open`: lendo ou a revisar. */
  status: z.enum(['open', 'confirmed', 'discarded']).default('open'),
});
export type ContractImportListQuery = z.input<typeof ContractImportListQuerySchema>;
export type ContractImportListQueryParsed = z.output<typeof ContractImportListQuerySchema>;

export const ContractImportSchema = z
  .object({
    ...ImportListCore,
    version: z.number().int().min(1),
    parties: z.array(ImportPartySchema),
    /** A empresa do cadastro com o CNPJ escolhido. Nula = será criada. */
    company: ImportCompanyMatchSchema.nullable(),
    /** O contrato que o aditivo muda. */
    contract: z
      .object({
        id: UuidSchema,
        number: z.number().int().min(1),
        companyName: z.string(),
        startsOn: IsoDateSchema,
        endsOn: IsoDateSchema.nullable(),
      })
      .nullable(),
    /** No aditivo, a pessoa confirmou que o contrato é este. */
    linkConfirmed: z.boolean(),
    /** Contratos da mesma empresa que podem ser a versão anterior deste. */
    related: z.array(ImportRelatedContractSchema),
    fields: z.array(ImportFieldSchema),
    prices: z.array(ImportPriceRowSchema),
    /** Cláusulas que se contradizem, com os trechos. */
    conflicts: z.array(
      z.object({
        key: ImportFieldKeySchema,
        message: z.string(),
        excerpts: z.array(z.object({ value: z.string(), source: ImportSourceSchema })),
      }),
    ),
    /** Anexos citados no texto que não vieram em nenhum arquivo. */
    missingAnnexes: z.array(z.object({ label: z.string(), prices: z.boolean(), source: ImportSourceSchema })),
    summary: z.object({
      filled: z.number().int().min(0),
      toReview: z.number().int().min(0),
      missingAnnexes: z.number().int().min(0),
    }),
    /** O que a confirmação vai fazer. */
    plan: z.object({
      company: z.enum(['create', 'link', 'update', 'none']),
      companyChanges: z.array(
        z.object({ key: ImportFieldKeySchema, before: z.string().nullable(), after: z.string().nullable() }),
      ),
      contract: z.enum(['create', 'amend']),
      termChanges: z.array(
        z.object({ key: ImportFieldKeySchema, before: z.string().nullable(), after: z.string().nullable() }),
      ),
      prices: z.object({
        added: z.number().int(),
        changed: z.number().int(),
        removed: z.number().int(),
        same: z.number().int(),
      }),
    }),
    /** O que falta para confirmar. Vazio = pode confirmar. */
    blockers: z.array(z.object({ target: z.string(), message: z.string() })),
    result: z
      .object({
        companyId: UuidSchema,
        contractId: UuidSchema,
        contractNumber: z.number().int().min(1),
        amendmentId: UuidSchema.nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'ContractImport' });
export type ContractImport = z.infer<typeof ContractImportSchema>;

/**
 * `POST /company-contract-imports/files`: o corpo é o próprio PDF. Sem `importId`, abre uma importação; com ele, anexa.
 * O mesmo arquivo de novo devolve a importação que já existe (`duplicate`).
 */
export const ContractImportUploadQuerySchema = z.object({
  importId: UuidSchema.optional(),
  kind: ContractDocumentKindSchema.optional(),
  /** Substitui este documento (o que não abriu, por exemplo). */
  replaces: UuidSchema.optional(),
  /** A importação começou na ficha desta empresa ou deste contrato. */
  companyId: UuidSchema.optional(),
  contractId: UuidSchema.optional(),
});
export type ContractImportUploadQuery = z.infer<typeof ContractImportUploadQuerySchema>;

export const ContractImportUploadResultSchema = z
  .object({
    importId: UuidSchema,
    documentId: UuidSchema,
    /** O arquivo já estava no sistema: nada foi criado. */
    duplicate: z.boolean(),
    status: ContractImportStatusSchema,
    /** O contrato que este mesmo arquivo já criou. */
    contractId: UuidSchema.nullable(),
    contractNumber: z.number().int().min(1).nullable(),
  })
  .meta({ id: 'ContractImportUploadResult' });
export type ContractImportUploadResult = z.infer<typeof ContractImportUploadResultSchema>;

/** Salva a revisão. Só o que veio muda; `reset` devolve o campo ao que a leitura achou. */
export const ContractImportUpdateRequestSchema = z
  .object({
    version: VersionSchema,
    fields: z.partialRecord(ImportFieldKeySchema, cleanMultilineText(0, 2000).nullable()).optional(),
    reset: z.array(ImportFieldKeySchema).max(IMPORT_FIELD_KEYS.length).optional(),
    prices: z.array(ImportPriceRowInputSchema).max(MAX_CONTRACT_PRICE_ITEMS).optional(),
    resetPrices: z.array(z.string().max(140)).max(MAX_CONTRACT_PRICE_ITEMS).optional(),
    kind: ContractImportKindSchema.optional(),
    /** O contrato do aditivo e a confirmação de que é ele. */
    contractId: UuidSchema.nullable().optional(),
    linkConfirmed: z.boolean().optional(),
    /** Qual das partes do documento é a empresa conveniada. */
    clientCnpj: z.string().max(20).overwrite(normalizeCnpj).refine(isValidCnpj, 'CNPJ inválido').optional(),
    documentKinds: z.record(UuidSchema, ContractDocumentKindSchema).optional(),
  })
  .meta({ id: 'ContractImportUpdateRequest' });
export type ContractImportUpdateRequest = z.input<typeof ContractImportUpdateRequestSchema>;
export type ContractImportUpdateParsed = z.output<typeof ContractImportUpdateRequestSchema>;

/** Confirmar, descartar ou reler: com a versão que a pessoa viu. */
export const ContractImportVersionRequestSchema = z
  .object({ version: VersionSchema })
  .meta({ id: 'ContractImportVersionRequest' });
export type ContractImportVersionRequest = z.input<typeof ContractImportVersionRequestSchema>;

/** Uma linha de `summary` para a tela: "18 campos preenchidos · 3 para revisar · 1 anexo pendente". */
export function importSummaryLabel(s: ContractImport['summary']): string {
  const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;
  return [
    plural(s.filled, 'campo preenchido', 'campos preenchidos'),
    ...(s.toReview ? [`${String(s.toReview)} para revisar`] : []),
    ...(s.missingAnnexes ? [plural(s.missingAnnexes, 'anexo pendente', 'anexos pendentes')] : []),
  ].join(' · ');
}
