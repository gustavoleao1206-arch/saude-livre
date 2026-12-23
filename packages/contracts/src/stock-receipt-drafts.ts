import { z } from 'zod';
import { CnpjValueSchema, isValidCnpj, normalizeCnpj } from './br.js';
import { draftText as text, hasNoDuplicates, listOf, PersonStampSchema, UuidSchema } from './common.js';
import { MoneyValueSchema } from './money.js';
import {
  isValidNfeAccessKey,
  type NfeDraft,
  NfeDraftItemSchema,
  NfeDraftSchema,
  normalizeNfeAccessKey,
} from './nfe.js';
import { IsoDateSchema } from './patients.js';
import { StockRefusalReasonSchema } from './stock.js';

/*
 * Conferência de uma nota em andamento (0.81.0, ADR-0061). O que a pessoa já preencheu fica guardado na API até a entrada
 * ser confirmada ou a conferência ser descartada, para sair da tela e continuar depois.
 *
 * Nada aqui movimenta o estoque: as doses só entram com `POST /stock/receipts`, que confere tudo de novo. Por isso os
 * campos aceitam o preenchimento pela metade, e só têm limite de tamanho.
 */

/** Corpo máximo de `POST` e `PUT /stock/receipt-drafts` (uma nota de 100 itens com lotes cabe com folga). */
export const STOCK_RECEIPT_DRAFT_MAX_BYTES = 512 * 1024;
export const STOCK_RECEIPT_DRAFT_MAX_LINES = 100;
/** Conferências abertas ao mesmo tempo em uma unidade. */
export const STOCK_RECEIPT_DRAFTS_PER_UNIT = 100;

const maybe = (max: number) => text(max).nullable();
const amount = z.number().nullable();
const lineNumber = z.number().int().min(1).max(9999).nullable();
/** Data ou "mês/ano", como a pessoa digitou. */
const typedDate = text(20);

const DraftCostsSchema = z.object({
  product: text(24),
  discount: text(24),
  freight: text(24),
  insurance: text(24),
  other: text(24),
  ipi: text(24),
  icmsSt: text(24),
});
/** O que veio da nota e acompanha o item até a entrada. */
const fromNote = {
  /** O item da nota de onde a linha saiu; nulo na linha digitada. */
  sourceNumber: lineNumber,
  invoiceItemNumber: lineNumber,
  supplierCode: maybe(60),
  gtin: maybe(20),
  ncm: maybe(20),
  cfop: maybe(20),
};

/** (0.93.0, ADR-0070) Como a apresentação do item foi escolhida. */
export const RECEIPT_IDENTIFIED_BY = ['supplier_code', 'gtin', 'anvisa', 'box', 'person', 'registered'] as const;
export type ReceiptIdentifiedBy = (typeof RECEIPT_IDENTIFIED_BY)[number];

const DraftLotSchema = z.object({
  lotNumber: text(60),
  expiresOn: typedDate,
  manufacturedOn: maybe(20),
  doses: amount,
  held: z.boolean(),
  holdReason: maybe(300),
  /** Conferido pelo leitor com este lote e esta validade. */
  checkedSignature: maybe(90),
});
const DraftItemSchema = z.object({
  ...fromNote,
  productId: maybe(36),
  orderItemId: maybe(36),
  /** Vazio enquanto a unidade da nota não foi definida. */
  commercialUnit: z.enum(['', 'pack', 'vial', 'dose']),
  quantity: amount,
  isBonus: z.boolean(),
  costs: DraftCostsSchema,
  confirmShortExpiry: z.boolean(),
  lots: z.array(DraftLotSchema).max(40),
  // (0.93.0, ADR-0070) Opcionais: a conferência guardada antes não os tem, e a tela anterior não os conhece.
  identifiedBy: z.enum(RECEIPT_IDENTIFIED_BY).nullable().optional(),
  /** O que estava no item quando a pessoa concluiu a conferência dele. Mudou, confere de novo. */
  conferredSignature: maybe(64).optional(),
  refused: z.boolean().optional(),
  refusedDoses: amount.optional(),
  refusalReason: z.union([StockRefusalReasonSchema, z.literal('')]).optional(),
  refusalNote: maybe(500).optional(),
  rememberSupplierCode: z.boolean().optional(),
  /** A última leitura da caixa que não confere com a nota, e o que a pessoa decidiu sobre ela. */
  boxReading: z
    .object({
      gtin: maybe(14),
      lotNumber: maybe(60),
      expiresOn: maybe(20),
      decision: z.enum(['pending', 'ignored', 'box']),
    })
    .nullable()
    .optional(),
});
const DraftConsumableSchema = z.object({
  ...fromNote,
  consumableId: maybe(36),
  quantity: amount,
  unitsPerPackage: amount,
  isBonus: z.boolean(),
  costs: DraftCostsSchema,
  refused: z.boolean(),
  refusedQuantity: amount,
  refusalReason: z.union([StockRefusalReasonSchema, z.literal('')]),
  refusalNote: maybe(500),
  lotNumber: maybe(60),
  expiresOn: maybe(20),
  /** (0.93.0) Como no item de vacina. */
  conferredSignature: maybe(64).optional(),
});
const DraftRefusalSchema = z.object({
  productId: maybe(36),
  commercialUnit: z.enum(['', 'pack', 'vial', 'dose']),
  quantity: amount,
  reason: z.union([StockRefusalReasonSchema, z.literal('')]),
  note: maybe(500),
});

export const StockReceiptDraftFormSchema = z
  .object({
    supplierId: maybe(36),
    /**
     * Com qual fornecedor as apresentações já foram procuradas (vazio: sem fornecedor cadastrado; nulo: ainda não foram).
     * Ao continuar, a mesma procura não troca o que a pessoa escolheu.
     */
    matchedWith: maybe(36),
    invoice: z.object({
      accessKey: text(64),
      number: amount,
      series: amount,
      issuedOn: text(20),
      issuerCnpj: text(20),
      recipientCnpj: text(20),
      total: text(24),
    }),
    arrivalTemperatureC: amount,
    storageEquipmentId: maybe(36),
    withoutOrderReason: text(500),
    branchReason: text(500),
    items: z.array(DraftItemSchema).max(STOCK_RECEIPT_DRAFT_MAX_LINES),
    consumables: z.array(DraftConsumableSchema).max(STOCK_RECEIPT_DRAFT_MAX_LINES),
    refusals: z.array(DraftRefusalSchema).max(50),
    installments: z.array(z.object({ number: text(60), dueOn: text(20), amount: text(24) })).max(120),
  })
  .meta({ id: 'StockReceiptDraftForm' });
export type StockReceiptDraftForm = z.infer<typeof StockReceiptDraftFormSchema>;

/** A nota como foi lida, com limite de tamanho em cada texto: é a referência da conferência e não muda. */
const DraftSourceSchema = NfeDraftSchema.extend({
  accessKey: text(64),
  issuedOn: text(20),
  issuerCnpj: text(20),
  issuerName: text(200),
  recipientCnpj: text(20),
  total: text(24),
  items: z
    .array(
      NfeDraftItemSchema.extend({
        gtin: maybe(20),
        invalidGtin: maybe(30).optional(),
        taxable: z
          .object({ gtin: maybe(20), unitText: text(20), quantity: text(24) })
          .nullable()
          .optional(),
        supplierCode: maybe(60).optional(),
        ncm: maybe(20).optional(),
        cfop: maybe(20).optional(),
        description: text(500),
        anvisaCode: maybe(20),
        commercialUnitText: text(20),
        quantity: text(24),
        unitPrice: text(30),
        productValue: text(24),
        discount: text(24),
        freight: text(24),
        insurance: text(24),
        other: text(24),
        ipi: text(24),
        icmsSt: text(24),
        taxDetails: z
          .array(z.object({ label: text(60), amount: text(24) }))
          .max(20)
          .optional(),
        lots: z
          .array(z.object({ lotNumber: text(60), quantity: text(24), manufacturedOn: maybe(20), expiresOn: text(20) }))
          .max(40),
      }),
    )
    .max(STOCK_RECEIPT_DRAFT_MAX_LINES),
  installments: z.array(z.object({ number: text(60), dueOn: text(20), amount: text(24) })).max(120),
  warnings: z.array(text(500)).max(300),
}).meta({ id: 'StockReceiptDraftSource' });

const pendingCount = z
  .number()
  .int()
  .min(0)
  .max(STOCK_RECEIPT_DRAFT_MAX_LINES * 2);

/** `POST /stock/receipt-drafts` (`stock.receive` na unidade; `Idempotency-Key`). Guarda a conferência da nota. */
export const StockReceiptDraftCreateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    /** A nota lida do XML, do PDF ou da foto; nula quando a pessoa digita a nota. */
    source: DraftSourceSchema.nullable(),
    /** Só o XML numera os itens com certeza. */
    fromXml: z.boolean(),
    form: StockReceiptDraftFormSchema,
    /** Itens com pendência, contados pela tela. Só informa a lista: a entrada confere tudo de novo. */
    pendingCount,
  })
  .refine((v) => !v.source || hasNoDuplicates(v.source.items.map((i) => i.itemNumber)), {
    path: ['source', 'items'],
    message: 'A nota tem itens com o número repetido',
  })
  .meta({ id: 'StockReceiptDraftCreateRequest' });
export type StockReceiptDraftCreateRequest = z.input<typeof StockReceiptDraftCreateRequestSchema>;
export type StockReceiptDraftCreateRequestParsed = z.output<typeof StockReceiptDraftCreateRequestSchema>;

/**
 * `PUT /stock/receipt-drafts/:id` (`stock.receive` na unidade; só quem pode continuar). `version` é a que a tela leu: se
 * outra pessoa ou outra aba salvou antes, 409 `resource.version_conflict` e nada é sobrescrito.
 */
export const StockReceiptDraftUpdateRequestSchema = z
  .object({ version: z.number().int().min(1), form: StockReceiptDraftFormSchema, pendingCount })
  .meta({ id: 'StockReceiptDraftUpdateRequest' });
export type StockReceiptDraftUpdateRequest = z.input<typeof StockReceiptDraftUpdateRequestSchema>;
export type StockReceiptDraftUpdateRequestParsed = z.output<typeof StockReceiptDraftUpdateRequestSchema>;

/**
 * `DELETE /stock/receipt-drafts/:id?version=`: a versão que a tela mostra. Se outra pessoa salvou depois, 409
 * `resource.version_conflict`: ninguém descarta o que não viu.
 */
export const StockReceiptDraftDiscardQuerySchema = z.object({
  version: z.coerce.number<number>({ error: 'Versão inválida' }).int().min(1),
});
export type StockReceiptDraftDiscardQuery = z.input<typeof StockReceiptDraftDiscardQuerySchema>;

export const StockReceiptDraftListQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }) });
export type StockReceiptDraftListQuery = z.input<typeof StockReceiptDraftListQuerySchema>;

const summary = {
  id: UuidSchema,
  unitId: UuidSchema,
  /** Nulo enquanto a nota digitada não tem número. */
  invoiceNumber: z.number().int().min(1).nullable(),
  /** O fornecedor cadastrado com o CNPJ do emitente ou, sem cadastro, o nome que veio na nota. */
  supplierName: z.string(),
  issuerCnpj: CnpjValueSchema.nullable(),
  issuedOn: IsoDateSchema.nullable(),
  /** Nulo para quem não vê custos e não começou a conferência. */
  total: MoneyValueSchema.nullable(),
  itemCount: z.number().int().min(0),
  pendingCount: z.number().int().min(0),
  /**
   * A pessoa pode abrir a conferência: recebe vacinas nesta unidade e começou esta nota ou vê os custos dela (os valores
   * da nota fazem parte da conferência).
   */
  canResume: z.boolean(),
  started: PersonStampSchema,
  updated: PersonStampSchema,
  version: z.number().int().min(1),
};
export const StockReceiptDraftSummarySchema = z.object(summary).meta({ id: 'StockReceiptDraftSummary' });
export type StockReceiptDraftSummary = z.infer<typeof StockReceiptDraftSummarySchema>;
/** `GET /stock/receipt-drafts?unitId=` (`stock.read` na unidade): as notas em conferência, as mais recentes antes. */
export const StockReceiptDraftListSchema = listOf(StockReceiptDraftSummarySchema).meta({ id: 'StockReceiptDraftList' });
export type StockReceiptDraftList = z.infer<typeof StockReceiptDraftListSchema>;

/** `GET /stock/receipt-drafts/:id`: a conferência completa, para continuar. */
export const StockReceiptDraftSchema = z
  .object({ ...summary, source: DraftSourceSchema.nullable(), fromXml: z.boolean(), form: StockReceiptDraftFormSchema })
  .meta({ id: 'StockReceiptDraft' });
export type StockReceiptDraft = z.infer<typeof StockReceiptDraftSchema>;

/**
 * A nota lida, no tamanho que a conferência guarda: um texto maior do que o permitido é cortado aqui, para um XML com
 * uma descrição longa demais não impedir de salvar.
 */
export function receiptDraftSource(note: NfeDraft): z.input<typeof DraftSourceSchema> {
  return {
    ...note,
    issuerName: note.issuerName.slice(0, 200),
    warnings: note.warnings.slice(0, 300).map((w) => w.slice(0, 500)),
    items: note.items.map((item) => ({
      ...item,
      description: item.description.slice(0, 500),
      commercialUnitText: item.commercialUnitText.slice(0, 20),
      ...(item.invalidGtin ? { invalidGtin: item.invalidGtin.slice(0, 30) } : {}),
      ...(item.taxable ? { taxable: { ...item.taxable, unitText: item.taxable.unitText.slice(0, 20) } } : {}),
    })),
  };
}

/** O que a lista mostra da nota, tirado do formulário: só o que já está certo; o resto fica nulo. */
export function receiptDraftHeader(form: StockReceiptDraftForm) {
  const { invoice } = form;
  const key = normalizeNfeAccessKey(invoice.accessKey);
  const cnpj = normalizeCnpj(invoice.issuerCnpj);
  const { number } = invoice;
  return {
    invoiceKey: isValidNfeAccessKey(key) ? key : null,
    invoiceNumber: number !== null && Number.isInteger(number) && number >= 1 && number <= 999_999_999 ? number : null,
    issuerCnpj: isValidCnpj(cnpj) ? cnpj : null,
    issuedOn: IsoDateSchema.safeParse(invoice.issuedOn).data ?? null,
    total: typedMoney(invoice.total),
    itemCount: form.items.length + form.consumables.length,
  };
}
/** "1.234,50" → "1234.50"; nulo quando o valor não está inteiro. */
function typedMoney(value: string): string | null {
  if (!/^(?:\d{1,12}|\d{1,3}(?:\.\d{3}){1,3})(?:,\d{1,2})?$/.test(value.trim())) return null;
  const [whole = '', cents = ''] = value.trim().replaceAll('.', '').split(',');
  return `${BigInt(whole).toString()}.${cents.padEnd(2, '0')}`;
}
