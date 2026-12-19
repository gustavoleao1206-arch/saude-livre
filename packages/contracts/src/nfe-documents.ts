import { z } from 'zod';
import { CnpjValueSchema } from './br.js';
import { CursorQuerySchema, IsoDateTimeSchema, pageOf, PersonStampSchema, UuidSchema } from './common.js';
import { FinanceNotePayableSchema } from './finance-titles.js';
import { MoneyValueSchema } from './money.js';
import { NfeAccessKeyValueSchema } from './nfe.js';
import { IsoDateSchema } from './patients.js';
import { StockTransferFiscalIssueSchema } from './stock-transfers.js';

/*
 * (0.68.0, ADR-0054) Notas de entrada em XML: a NF-e (modelo 55) que chega a um CNPJ da rede, lida e guardada pela API.
 * O arquivo fica cifrado e os impostos de cada item, em colunas. Ver: `fiscal.read` numa unidade do CNPJ. Enviar:
 * `stock.receive`, `stock.transfer` ou `fiscal.write` na unidade.
 */

export const NFE_DOCUMENT_FILE_TYPE = 'application/xml';
export const NFE_DOCUMENT_MAX_BYTES = 2 * 1024 * 1024;

/** `purchase`: o emitente é de fora; `transfer`: o emitente também é um CNPJ da rede. */
export const NFE_DOCUMENT_KINDS = ['purchase', 'transfer'] as const;
export const NfeDocumentKindSchema = z.enum(NFE_DOCUMENT_KINDS, { error: 'Selecione o tipo da nota' });
export type NfeDocumentKind = z.infer<typeof NfeDocumentKindSchema>;
export const NFE_DOCUMENT_KIND_LABELS: Record<NfeDocumentKind, string> = {
  purchase: 'Compra',
  transfer: 'Transferência',
};

/** Calculada: a nota já tem, ou não, a entrada (compra) ou o envio (transferência) no estoque. */
export const NFE_DOCUMENT_SITUATIONS = ['pending', 'linked'] as const;
export const NfeDocumentSituationSchema = z.enum(NFE_DOCUMENT_SITUATIONS, { error: 'Selecione a situação' });
export type NfeDocumentSituation = z.infer<typeof NfeDocumentSituationSchema>;
export const NFE_DOCUMENT_SITUATION_LABELS: Record<NfeDocumentKind, Record<NfeDocumentSituation, string>> = {
  purchase: { pending: 'Sem entrada no estoque', linked: 'Entrada registrada' },
  transfer: { pending: 'Sem envio', linked: 'Envio registrado' },
};

/** Regime do emitente (`CRT`). */
export const NFE_TAX_REGIME_LABELS: Readonly<Record<string, string>> = {
  '1': 'Simples Nacional',
  '2': 'Simples Nacional, acima do sublimite',
  '3': 'Regime normal',
  '4': 'MEI',
};

/**
 * CFOP de transferência de mercadoria comprada de terceiros (ADR-0054): no mesmo estado (5) e entre estados (6). O final
 * 409 é o da mercadoria com substituição tributária; qual usar é decisão de quem emite.
 */
export const NFE_TRANSFER_CFOPS = ['5152', '5409', '6152', '6409'] as const;

/**
 * `POST /fiscal/nfe-documents?unitId=`: o corpo é o próprio arquivo (`application/xml`, até 2 MB). Enviar o mesmo arquivo
 * de novo devolve a nota já guardada (`created: false`). Sem valores: quem recebe a mercadoria pode não ver custos.
 */
export const NfeDocumentUploadQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }) });
export type NfeDocumentUploadQuery = z.input<typeof NfeDocumentUploadQuerySchema>;
export const NfeDocumentStoredSchema = z
  .object({
    id: UuidSchema,
    kind: NfeDocumentKindSchema,
    accessKey: NfeAccessKeyValueSchema,
    number: z.number().int(),
    series: z.number().int(),
    issuedOn: IsoDateSchema,
    issuerCnpj: CnpjValueSchema,
    issuerName: z.string(),
    /** Falso quando a nota já estava guardada. */
    created: z.boolean(),
  })
  .meta({ id: 'NfeDocumentStored' });
export type NfeDocumentStored = z.infer<typeof NfeDocumentStoredSchema>;

export const NfeDocumentSchema = z
  .object({
    id: UuidSchema,
    kind: NfeDocumentKindSchema,
    situation: NfeDocumentSituationSchema,
    accessKey: NfeAccessKeyValueSchema,
    number: z.number().int(),
    series: z.number().int(),
    issuedOn: IsoDateSchema,
    /** Natureza da operação, como veio na nota. */
    operation: z.string(),
    issuer: z.object({ cnpj: CnpjValueSchema, name: z.string() }),
    recipient: z.object({ legalEntityId: UuidSchema, cnpj: CnpjValueSchema, name: z.string() }),
    /**
     * A transferência ainda viaja e quem vê pode fazer a contagem no destino: itens, valores e XML ficam escondidos
     * até a conferência (ADR-0024).
     */
    blind: z.boolean(),
    /** Nulos enquanto `blind`. */
    total: MoneyValueSchema.nullable(),
    itemCount: z.number().int().min(1).nullable(),
    /** O recebimento ou a transferência que usou a nota; nulo quando nenhum usou. */
    link: z.object({ type: z.enum(['receipt', 'transfer']), id: UuidSchema, unitName: z.string() }).nullable(),
    stored: PersonStampSchema,
  })
  .meta({ id: 'NfeDocument' });
export type NfeDocument = z.infer<typeof NfeDocumentSchema>;

/** `GET /fiscal/nfe-documents` (`fiscal.read`), da emissão mais recente para a mais antiga. */
export const NfeDocumentListQuerySchema = CursorQuerySchema.extend({
  /** Só as notas do CNPJ desta unidade. */
  unitId: UuidSchema.optional(),
  kind: NfeDocumentKindSchema.optional(),
  situation: NfeDocumentSituationSchema.optional(),
  number: z
    .string()
    .trim()
    .regex(/^\d{1,9}$/, 'Digite só os números da nota')
    .optional(),
  from: z.iso.date({ error: 'Data inicial inválida' }).optional(),
  to: z.iso.date({ error: 'Data final inválida' }).optional(),
}).refine((q) => !q.from || !q.to || q.from <= q.to, {
  message: 'A data final vem depois da inicial',
  path: ['to'],
});
export type NfeDocumentListQuery = z.input<typeof NfeDocumentListQuerySchema>;
export type NfeDocumentListQueryParsed = z.output<typeof NfeDocumentListQuerySchema>;
export const NfeDocumentPageSchema = pageOf(NfeDocumentSchema).meta({ id: 'NfeDocumentPage' });
export type NfeDocumentPage = z.infer<typeof NfeDocumentPageSchema>;

/** Um imposto do item, como destacado na nota. Campo que a nota não traz vem nulo, nunca zero. */
export const NfeItemTaxSchema = z
  .object({
    /** CST ou, no ICMS do Simples Nacional, CSOSN. */
    code: z.string().nullable(),
    base: MoneyValueSchema.nullable(),
    /** Alíquota em %, com até 4 casas. */
    rate: z.string().nullable(),
    amount: MoneyValueSchema.nullable(),
  })
  .meta({ id: 'NfeItemTax' });
export type NfeItemTax = z.infer<typeof NfeItemTaxSchema>;

export const NfeDocumentItemSchema = z
  .object({
    itemNumber: z.number().int().min(1),
    supplierCode: z.string().nullable(),
    gtin: z.string().nullable(),
    description: z.string(),
    anvisaCode: z.string().nullable(),
    ncm: z.string().nullable(),
    cest: z.string().nullable(),
    cfop: z.string().nullable(),
    unit: z.string(),
    /** Na unidade da nota, com 4 casas. */
    quantity: z.string(),
    unitPrice: z.string(),
    productValue: MoneyValueSchema,
    discount: MoneyValueSchema,
    freight: MoneyValueSchema,
    insurance: MoneyValueSchema,
    other: MoneyValueSchema,
    icmsSt: MoneyValueSchema.nullable(),
    icms: NfeItemTaxSchema.nullable(),
    ipi: NfeItemTaxSchema.nullable(),
    pis: NfeItemTaxSchema.nullable(),
    cofins: NfeItemTaxSchema.nullable(),
    ibsCbs: z
      .object({
        cst: z.string().nullable(),
        /** Classificação tributária do IBS e da CBS (`cClassTrib`). */
        classCode: z.string().nullable(),
        base: MoneyValueSchema.nullable(),
        ibsAmount: MoneyValueSchema.nullable(),
        cbsAmount: MoneyValueSchema.nullable(),
      })
      .nullable(),
    lots: z.array(
      z.object({
        lotNumber: z.string(),
        quantity: z.string(),
        manufacturedOn: IsoDateSchema.nullable(),
        expiresOn: IsoDateSchema.nullable(),
      }),
    ),
  })
  .meta({ id: 'NfeDocumentItem' });
export type NfeDocumentItem = z.infer<typeof NfeDocumentItemSchema>;

/**
 * `GET /fiscal/nfe-documents/:id` (`fiscal.read`). `POST /fiscal/nfe-documents/:id/payable` (`finance.write`; 0.72.0) lança a
 * conta a pagar "a conferir" da compra que não entrou no estoque, uma por duplicata, e devolve a nota.
 */
export const NfeDocumentDetailSchema = NfeDocumentSchema.extend({
  issuerState: z.string().nullable(),
  issuerStateRegistration: z.string().nullable(),
  /** `CRT` do emitente (`NFE_TAX_REGIME_LABELS`). */
  issuerTaxRegime: z.string().nullable(),
  authorizedAt: IsoDateTimeSchema.nullable(),
  /** Totais da nota; nulos enquanto `blind` ou quando a nota não traz. */
  totals: z
    .object({
      products: MoneyValueSchema,
      discount: MoneyValueSchema.nullable(),
      freight: MoneyValueSchema.nullable(),
      insurance: MoneyValueSchema.nullable(),
      other: MoneyValueSchema.nullable(),
      icms: MoneyValueSchema.nullable(),
      icmsSt: MoneyValueSchema.nullable(),
      ipi: MoneyValueSchema.nullable(),
      pis: MoneyValueSchema.nullable(),
      cofins: MoneyValueSchema.nullable(),
      ibs: MoneyValueSchema.nullable(),
      cbs: MoneyValueSchema.nullable(),
    })
    .nullable(),
  /** Vazio enquanto `blind`. */
  items: z.array(NfeDocumentItemSchema),
  /**
   * (0.72.0, ADR-0054 §13) As contas a pagar da compra, que nasceram do recebimento no estoque ou da própria nota. Vazio na
   * transferência; nulo para quem não tem `finance.read` numa unidade do CNPJ.
   */
  payables: z.array(FinanceNotePayableSchema).nullable(),
}).meta({ id: 'NfeDocumentDetail' });
export type NfeDocumentDetail = z.infer<typeof NfeDocumentDetailSchema>;

/** Itens de cada lista de pendências; acima disso, `truncated`. */
export const NFE_PENDING_LIMIT = 100;

/** `GET /fiscal/nfe-documents/pending` (`fiscal.read`): o que falta para as notas de entrada ficarem em ordem. */
export const NfeDocumentPendingQuerySchema = z.object({ unitId: UuidSchema.optional() });
export type NfeDocumentPendingQuery = z.input<typeof NfeDocumentPendingQuerySchema>;
export const NfeDocumentPendingSchema = z
  .object({
    /** Recebimentos valendo cuja nota ainda não tem o XML guardado. */
    receiptsWithoutXml: z.array(
      z.object({
        receiptId: UuidSchema,
        unitName: z.string(),
        supplierName: z.string(),
        invoiceNumber: z.number().int(),
        accessKey: NfeAccessKeyValueSchema,
        issuedOn: IsoDateSchema,
        receivedAt: IsoDateTimeSchema,
      }),
    ),
    /** Transferências cuja nota precisa de ajuste. */
    transferIssues: z.array(
      z.object({
        transferId: UuidSchema,
        transferNumber: z.number().int(),
        fromUnitName: z.string(),
        toUnitName: z.string(),
        issue: StockTransferFiscalIssueSchema,
      }),
    ),
    truncated: z.boolean(),
  })
  .meta({ id: 'NfeDocumentPending' });
export type NfeDocumentPending = z.infer<typeof NfeDocumentPendingSchema>;
