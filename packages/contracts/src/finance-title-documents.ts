import { z } from 'zod';
import { cleanText, listOf, nullableFormField, PersonStampSchema, UuidSchema, VersionSchema } from './common.js';
import { isValidCnpj, normalizeCnpj } from './br.js';
import { DOCUMENT_READING_FILE_TYPES, PaymentCodeInputSchema } from './document-reading.js';
import { FinanceTitleListItemSchema, MAX_MANUAL_TITLE_INSTALLMENTS } from './finance-titles.js';
import { MoneySchema } from './money.js';
import { IsoDateSchema } from './patients.js';

/*
 * (0.85.0, ADR-0064) O documento da conta a pagar: a busca da conta que já existe, o vínculo do boleto a ela e o arquivo
 * guardado. Resolve o caso da nota que entrou pelo Estoque ou pelo Fiscal "Sem vencimento" e recebe o boleto dias depois:
 * a conta é completada, nunca lançada de novo.
 */

const PositiveMoneySchema = MoneySchema.refine((v) => Number(v) > 0, 'O valor precisa ser maior que zero');

// ---------------------------------------------------------------- busca da conta que já existe

/** Quanto a conta encontrada se parece com o documento. */
export const FINANCE_DOCUMENT_MATCH_LEVELS = ['duplicate', 'exact', 'possible'] as const;
export type FinanceDocumentMatchLevel = (typeof FINANCE_DOCUMENT_MATCH_LEVELS)[number];

/** Por que a conta apareceu. Fornecedor e valor iguais, sozinhos, nunca provam que é a mesma conta. */
export const FINANCE_DOCUMENT_MATCH_REASONS = [
  'same_payment_code',
  'same_file',
  'same_document_number',
  'same_supplier',
  'same_amount',
  'amount_is_total',
  'amount_is_part',
  'same_due_date',
  'no_due_date',
  'recurring',
] as const;
export type FinanceDocumentMatchReason = (typeof FINANCE_DOCUMENT_MATCH_REASONS)[number];
export const FINANCE_DOCUMENT_MATCH_REASON_LABELS: Record<FinanceDocumentMatchReason, string> = {
  same_payment_code: 'Mesmo código de pagamento',
  same_file: 'Este arquivo já está na conta',
  same_document_number: 'Mesmo número de documento',
  same_supplier: 'Mesmo fornecedor',
  same_amount: 'Mesmo valor',
  amount_is_total: 'A soma das parcelas é o valor da conta',
  amount_is_part: 'O boleto é uma parte do valor da conta',
  same_due_date: 'Mesmo vencimento',
  no_due_date: 'Sem vencimento',
  recurring: 'Despesa fixa deste fornecedor',
};

/** O que dá para fazer com a conta: completar, dividir em parcelas ou só ver (já paga, cancelada ou de outra área). */
export const FINANCE_DOCUMENT_MATCH_ACTIONS = ['link', 'split', 'none'] as const;
export type FinanceDocumentMatchAction = (typeof FINANCE_DOCUMENT_MATCH_ACTIONS)[number];

/**
 * `POST /finance/titles/document-matches` (`finance.write` na unidade; `POST` para o CNPJ e o código não irem na URL): as
 * contas a pagar que podem ser as do documento. Só leitura. Procura nas unidades em que a pessoa lança.
 */
export const FinanceDocumentMatchRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    supplierId: UuidSchema.nullable().default(null),
    cnpj: z.string().max(20).overwrite(normalizeCnpj).refine(isValidCnpj, 'CNPJ inválido').nullable().default(null),
    documentNumber: nullableFormField(cleanText(1, 60)).default(null),
    /** O valor a pagar (a soma, com parcelas). */
    amount: PositiveMoneySchema.nullable().default(null),
    /** O total da nota, quando está impresso. */
    documentTotal: PositiveMoneySchema.nullable().default(null),
    parcels: z
      .array(
        z.object({
          dueOn: IsoDateSchema.nullable(),
          amount: PositiveMoneySchema.nullable(),
          paymentCode: nullableFormField(PaymentCodeInputSchema),
        }),
      )
      .max(MAX_MANUAL_TITLE_INSTALLMENTS)
      .default([]),
    /** SHA-256 do arquivo, para achar o que já foi guardado. */
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/, 'Resumo do arquivo inválido')
      .nullable()
      .default(null),
  })
  .meta({ id: 'FinanceDocumentMatchRequest' });
export type FinanceDocumentMatchRequest = z.input<typeof FinanceDocumentMatchRequestSchema>;

export const FinanceDocumentMatchSchema = z
  .object({
    title: FinanceTitleListItemSchema,
    level: z.enum(FINANCE_DOCUMENT_MATCH_LEVELS),
    reasons: z.array(z.enum(FINANCE_DOCUMENT_MATCH_REASONS)),
    action: z.enum(FINANCE_DOCUMENT_MATCH_ACTIONS),
    /** A conta já tem um código de pagamento, que o do documento trocaria. */
    replacesPaymentCode: z.boolean(),
    /** A parcela do documento que combina com esta conta (posição em `parcels`); nula sem parcela certa. */
    parcel: z.number().int().min(0).nullable(),
  })
  .meta({ id: 'FinanceDocumentMatch' });
export type FinanceDocumentMatch = z.infer<typeof FinanceDocumentMatchSchema>;
/** Primeiro as repetidas, depois as certas e as possíveis; no máximo 20. */
export const FinanceDocumentMatchListSchema = listOf(FinanceDocumentMatchSchema).meta({
  id: 'FinanceDocumentMatchList',
});
export type FinanceDocumentMatchList = z.infer<typeof FinanceDocumentMatchListSchema>;

// ---------------------------------------------------------------- vínculo

/**
 * `POST /finance/titles/link-document` (`finance.write` na unidade de cada conta; `Idempotency-Key` obrigatória) → as
 * contas completadas (`FinanceTitleList`). Nada é lançado de novo e o valor total de cada conta não muda.
 * - Uma parcela: completa o vencimento e o código de pagamento da conta. O valor da parcela é o da conta.
 * - Mais de uma: divide a conta "a conferir" em parcelas, com a mesma origem (o recebimento ou a nota). A soma tem de ser
 *   o valor da conta (`finance.installments_mismatch`). Parcela sem vencimento é a que ainda espera o boleto.
 * - `documentNumber` só entra na conta que não tem número.
 * - Código de pagamento de outra conta: `finance.payment_code_in_use`.
 */
export const FinanceTitleLinkDocumentRequestSchema = z
  .object({
    documentNumber: nullableFormField(cleanText(1, 60)).default(null),
    titles: z
      .array(
        z.object({
          titleId: UuidSchema,
          version: VersionSchema,
          parcels: z
            .array(
              z.object({
                dueOn: IsoDateSchema.nullable(),
                amount: PositiveMoneySchema,
                paymentCode: nullableFormField(PaymentCodeInputSchema).default(null),
              }),
            )
            .min(1, 'Informe ao menos uma parcela')
            .max(MAX_MANUAL_TITLE_INSTALLMENTS),
        }),
      )
      .min(1, 'Selecione a conta')
      .max(12, 'Ligue no máximo 12 contas por vez'),
  })
  .superRefine((v, ctx) => {
    const codes = v.titles.flatMap((t) => t.parcels.flatMap((p) => p.paymentCode ?? []));
    if (new Set(codes).size !== codes.length) {
      ctx.addIssue({ code: 'custom', path: ['titles'], message: 'O mesmo código de pagamento está em duas parcelas' });
    }
    if (new Set(v.titles.map((t) => t.titleId)).size !== v.titles.length) {
      ctx.addIssue({ code: 'custom', path: ['titles'], message: 'A mesma conta aparece duas vezes' });
    }
  })
  .meta({ id: 'FinanceTitleLinkDocumentRequest' });
export type FinanceTitleLinkDocumentRequest = z.input<typeof FinanceTitleLinkDocumentRequestSchema>;

// ---------------------------------------------------------------- arquivo guardado

/** O arquivo original da conta: o que a leitura aceita e o XML da nota. */
export const FINANCE_TITLE_FILE_TYPES = [...DOCUMENT_READING_FILE_TYPES, 'application/xml'] as const;
export type FinanceTitleFileType = (typeof FINANCE_TITLE_FILE_TYPES)[number];
export const FINANCE_TITLE_FILE_MAX_BYTES = 5 * 1024 * 1024;
export const FINANCE_TITLE_FILES_PER_TITLE = 10;

/**
 * Arquivo guardado na conta. `POST /finance/titles/:id/attachments` (`finance.write` na unidade; corpo = o arquivo
 * cru; `X-File-Name` e `Idempotency-Key`), `GET /finance/titles/:id/attachments` e `GET /finance/titles/attachments/:id/file`
 * (`finance.read` na unidade). Só inclusão. O mesmo arquivo na mesma conta não entra duas vezes: volta o que já estava.
 */
export const FinanceTitleAttachmentSchema = z
  .object({
    id: UuidSchema,
    /** A conta que recebeu o arquivo; as outras parcelas do mesmo lançamento também o mostram. */
    titleId: UuidSchema,
    fileName: z.string(),
    contentType: z.enum(FINANCE_TITLE_FILE_TYPES),
    sizeBytes: z.number().int().min(1),
    created: PersonStampSchema,
  })
  .meta({ id: 'FinanceTitleAttachment' });
export type FinanceTitleAttachment = z.infer<typeof FinanceTitleAttachmentSchema>;
export const FinanceTitleAttachmentListSchema = listOf(FinanceTitleAttachmentSchema).meta({
  id: 'FinanceTitleAttachmentList',
});
export type FinanceTitleAttachmentList = z.infer<typeof FinanceTitleAttachmentListSchema>;
/**
 * O nome do arquivo vai neste cabeçalho, com `encodeURIComponent`, e nunca na URL: ele pode trazer o nome de uma pessoa, e
 * a URL fica nos registros dos servidores.
 */
export const FINANCE_TITLE_FILE_NAME_HEADER = 'X-File-Name';
export const FinanceTitleFileNameSchema = cleanText(1, 120).refine((v) => !/[\\/]/.test(v), 'Nome de arquivo inválido');
