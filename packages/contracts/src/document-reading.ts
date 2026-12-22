import { z } from 'zod';
import { UuidSchema } from './common.js';
import { MoneyValueSchema } from './money.js';
import { NfeDraftSchema } from './nfe.js';
import { IsoDateSchema } from './patients.js';
import { type PaymentCodeErrorReason, parsePaymentCode } from './payment-codes.js';

/*
 * ADR-0037 (contratos 0.39.0) — Leitura de documentos para digitar o mínimo. O sistema PREENCHE um rascunho; a
 * pessoa confere e salva pela rota de sempre (nada é gravado pela leitura). Primeiro a leitura grátis (código do
 * boleto, da arrecadação e chave da NF-e, conferidos pelos dígitos verificadores, `payment-codes.ts`); quando ela não
 * basta, a IA (Claude Opus 5.5), com limite por rede e por pessoa. O arquivo vai cru no corpo (como a importação,
 * ADR-0033), fica só em memória e nunca vai para log nem auditoria.
 */

/** Tamanho máximo do arquivo enviado (a tela reduz a foto antes de enviar). */
export const DOCUMENT_READING_MAX_BYTES = 5 * 1024 * 1024;
/**
 * Tipos aceitos no `Content-Type` do envio. O XML da NF-e não vai à API: a tela o lê na hora, sem custo
 * (`lib/nfe/read-nfe-xml.ts`, o mesmo do recebimento de estoque).
 */
export const DOCUMENT_READING_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const;
export type DocumentReadingFileType = (typeof DOCUMENT_READING_FILE_TYPES)[number];
/** Leituras por IA por pessoa, por hora (fixo; o limite por rede fica em Configurações). */
export const DOCUMENT_AI_READS_PER_USER_HOUR = 30;
/** Padrão do limite mensal da rede (`documentAiReadsPerMonth`); 0 desliga a IA na rede. */
export const DEFAULT_DOCUMENT_AI_READS_PER_MONTH = 300;

const PAYMENT_CODE_ERRORS: Record<PaymentCodeErrorReason, string> = {
  length: 'O código precisa ter 44, 47 ou 48 dígitos',
  check_digit: 'O código não confere (dígito verificador). Confira no documento',
  not_a_code: 'Isto não é o código de um boleto nem de uma conta',
};

/**
 * Código de pagamento da conta a pagar (0.39.0): a linha digitável ou o código de barras, do boleto ou da arrecadação,
 * com ou sem pontos, espaços e hífens. Sai como a linha digitável, só dígitos (47 no boleto, 48 na arrecadação), já
 * conferida pelos dígitos verificadores. A data de hoje só escolhe o ciclo do vencimento, que aqui não é usado.
 */
const todayUtc = (): string => new Date().toISOString().slice(0, 10);
export const PaymentCodeInputSchema = z
  .string({ error: 'Informe o código de pagamento' })
  .trim()
  .max(120, { message: 'Use no máximo 120 caracteres', abort: true })
  .superRefine((value, ctx) => {
    const result = parsePaymentCode(value, todayUtc());
    if (!result.ok) ctx.addIssue({ code: 'custom', message: PAYMENT_CODE_ERRORS[result.reason] });
  })
  // Sem `transform` (o OpenAPI de entrada não o representa): o `overwrite` troca pela linha digitável já conferida.
  .overwrite((value) => {
    const result = parsePaymentCode(value, todayUtc());
    return result.ok ? result.digitableLine : value;
  });

/**
 * (0.85.0, ADR-0064) De onde veio o texto da leitura grátis: `text` (o texto do próprio PDF), `ocr` (o reconhecimento da
 * foto ou da página escaneada), `mixed` (os dois) ou `none` (nenhum texto).
 */
export const DOCUMENT_READING_METHODS = ['text', 'ocr', 'mixed', 'none'] as const;
export type DocumentReadingMethod = (typeof DOCUMENT_READING_METHODS)[number];

/** De onde veio o rascunho: `local` (grátis: código, chave ou XML) ou `ai` (a leitura paga). */
export const DOCUMENT_READING_SOURCES = ['local', 'ai'] as const;
export const DocumentReadingSourceSchema = z.enum(DOCUMENT_READING_SOURCES);
export type DocumentReadingSource = z.infer<typeof DocumentReadingSourceSchema>;

/** O que o documento parece ser. */
export const DOCUMENT_KINDS = ['boleto', 'utility_bill', 'nfe', 'other'] as const;
export const DocumentKindSchema = z.enum(DOCUMENT_KINDS);
export type DocumentKind = z.infer<typeof DocumentKindSchema>;
export const DOCUMENT_KIND_LABELS: Record<DocumentKind, string> = {
  boleto: 'Boleto',
  utility_bill: 'Conta de consumo ou tributo',
  nfe: 'Nota fiscal',
  other: 'Outro documento',
};

/** Telas que usam a leitura (vão na auditoria). */
export const DOCUMENT_READING_SCREENS = ['finance_title', 'stock_receipt', 'vaccine_card'] as const;
export type DocumentReadingScreen = (typeof DOCUMENT_READING_SCREENS)[number];

/**
 * Avisos da leitura: a tela mostra o texto do rótulo. Nenhum cita o valor, o fornecedor ou o código lido (só o
 * motivo).
 */
export const DOCUMENT_READING_WARNINGS = [
  'ai_disabled',
  'ai_network_limit',
  'ai_user_limit',
  'ai_unavailable',
  'ai_refused',
  'code_invalid',
  'amount_from_code',
  'due_date_from_code',
  'supplier_not_registered',
  'several_installments',
  'nothing_found',
  'pdf_unreadable',
  // 0.85.0 (ADR-0064): o motivo da falha, as páginas, os vários boletos e de quem é a conta.
  'pdf_password',
  'file_damaged',
  'pdf_without_text',
  'ocr_disabled',
  'ocr_unavailable',
  'illegible',
  'pages_not_read',
  'several_payment_codes',
  'several_suppliers',
  'parcels_total_differs',
  'payer_other_unit',
  'payer_not_ours',
  // 0.41.0: a leitura da DANFE no recebimento de estoque.
  'not_an_invoice',
  'nfe_key_missing',
  'nfe_fields_from_key',
  'nfe_items_missing',
  'nfe_lots_incomplete',
] as const;
export const DocumentReadingWarningSchema = z.enum(DOCUMENT_READING_WARNINGS);
export type DocumentReadingWarning = z.infer<typeof DocumentReadingWarningSchema>;
export const DOCUMENT_READING_WARNING_LABELS: Record<DocumentReadingWarning, string> = {
  ai_disabled: 'A leitura por inteligência artificial não está ligada. Preencha o que faltou.',
  ai_network_limit: 'A rede chegou ao limite de leituras por inteligência artificial do mês. Preencha o que faltou.',
  ai_user_limit: 'Você chegou ao limite de leituras por inteligência artificial desta hora. Preencha o que faltou.',
  ai_unavailable: 'A leitura por inteligência artificial não respondeu agora. Preencha o que faltou ou tente de novo.',
  ai_refused: 'A inteligência artificial não leu este documento. Preencha à mão.',
  code_invalid: 'O código de pagamento lido não confere (dígito verificador). Confira no documento e digite.',
  amount_from_code: 'O valor lido era diferente do código de pagamento: vale o do código.',
  due_date_from_code: 'O vencimento lido era diferente do código de pagamento: vale o do código.',
  supplier_not_registered: 'O fornecedor do documento ainda não está cadastrado.',
  several_installments: 'A nota tem mais de uma parcela. Confira o vencimento e o valor de cada uma.',
  nothing_found: 'Não foi possível ler os dados deste documento. Preencha à mão.',
  pdf_unreadable: 'O PDF está protegido ou danificado.',
  pdf_password: 'Este PDF pede senha para abrir. Salve uma cópia sem senha ou envie uma foto do documento.',
  file_damaged: 'O arquivo está danificado e não abriu. Baixe de novo ou envie uma foto do documento.',
  pdf_without_text:
    'O PDF abriu, mas não tem texto nem imagem que dê para ler. Pode estar incompleto: baixe de novo ou envie uma foto.',
  ocr_disabled: 'A leitura de fotos e de páginas escaneadas não está ligada neste servidor. Preencha o que faltou.',
  ocr_unavailable: 'A leitura da imagem não respondeu agora. Tente de novo ou preencha o que faltou.',
  illegible: 'A imagem não ficou legível. Tire outra foto, de perto, com luz e sem sombra.',
  pages_not_read: 'Algumas páginas não foram lidas. Confira se falta alguma parcela.',
  several_payment_codes: 'O arquivo tem mais de um boleto. Confira o vencimento e o valor de cada um.',
  several_suppliers:
    'O arquivo tem contas de mais de um fornecedor. Só a primeira foi lida: envie as outras separadas.',
  parcels_total_differs: 'A soma das parcelas é diferente do total da nota. Confira antes de salvar.',
  payer_other_unit: 'O documento está no CNPJ de outra unidade da rede. Confira a unidade desta conta.',
  payer_not_ours: 'O CNPJ de quem paga, no documento, não é de nenhuma unidade da rede.',
  not_an_invoice: 'Este documento não parece uma nota fiscal (DANFE). Confira o arquivo.',
  nfe_key_missing: 'A chave de acesso não foi lida: digite os 44 números que ficam perto do código de barras.',
  nfe_fields_from_key: 'O número, a série ou o emitente lidos eram diferentes da chave de acesso: vale o da chave.',
  nfe_items_missing: 'Os itens da nota não foram lidos: informe os itens, os lotes e as validades.',
  nfe_lots_incomplete: 'Faltou ler o lote ou a validade de algum item: confira na nota e complete.',
};

/** Campos do rascunho da conta que vieram do documento (a tela marca "lido do documento"). */
export const FINANCE_DRAFT_FIELDS = [
  'supplier',
  'documentNumber',
  'description',
  'dueOn',
  'amount',
  'paymentCode',
  'categoryId',
  // 0.85.0
  'issuedOn',
  'series',
] as const;
export type FinanceDraftField = (typeof FINANCE_DRAFT_FIELDS)[number];

export const DocumentReadingInfoSchema = z.object({
  source: DocumentReadingSourceSchema,
  kind: DocumentKindSchema,
  warnings: z.array(DocumentReadingWarningSchema),
});
export type DocumentReadingInfo = z.infer<typeof DocumentReadingInfoSchema>;

/** (0.85.0) Uma parcela lida: o que não estava no documento vem nulo. */
export const FinanceDocumentParcelSchema = z.object({
  dueOn: IsoDateSchema.nullable(),
  amount: MoneyValueSchema.nullable(),
  /** Linha digitável conferida, só números. */
  paymentCode: z.string().nullable(),
});
export type FinanceDocumentParcel = z.infer<typeof FinanceDocumentParcelSchema>;

/**
 * `POST /finance/titles/read-document` (`finance.write` na unidade; corpo = o arquivo cru, `Content-Type` de
 * `DOCUMENT_READING_FILE_TYPES`, até 5 MB) → rascunho de uma conta a PAGAR. O que não foi lido vem nulo. A tela abre
 * o lançamento manual (`FinanceTitleCreateRequest`) preenchido; a pessoa confere e salva.
 * - `supplier`: o fornecedor cadastrado com o CNPJ do documento (`supplierId`), ou o CNPJ e o nome lidos, para
 *   cadastrar (`supplierId` nulo, aviso `supplier_not_registered`).
 * - `paymentCode`: a linha digitável (47 ou 48 dígitos, só números) já conferida pelos dígitos verificadores.
 * - `categoryId`: a categoria da última conta a pagar desse fornecedor (sugestão).
 * - `recurringMatch` (Despesas fixas): o fornecedor é de um modelo de despesa fixa ativo da unidade; `title` é o título
 *   já gerado com o vencimento mais próximo do lido (nulo se ainda não há), para a tela oferecer "atualizar a conta
 *   do mês" (`PATCH /finance/titles/:id`).
 */
export const FinanceTitleDocumentDraftSchema = z
  .object({
    reading: DocumentReadingInfoSchema,
    filled: z.array(z.enum(FINANCE_DRAFT_FIELDS)),
    supplier: z
      .object({
        supplierId: UuidSchema.nullable(),
        name: z.string().nullable(),
        /** 14 dígitos. */
        cnpj: z.string().nullable(),
        /** (0.85.0) Quando quem recebe é uma pessoa: só mascarado, para conferir. */
        cpfMasked: z.string().nullable(),
      })
      .nullable(),
    /** (0.85.0) Sem o CNPJ no cadastro: os fornecedores ativos de nome parecido, para a pessoa escolher. */
    supplierSuggestions: z.array(z.object({ id: UuidSchema, name: z.string(), cnpj: z.string() })).max(5),
    documentNumber: z.string().nullable(),
    /** (0.85.0) Série da nota. */
    series: z.string().nullable(),
    description: z.string().nullable(),
    /** (0.85.0) Emissão impressa (nunca a do processamento do boleto). */
    issuedOn: IsoDateSchema.nullable(),
    dueOn: IsoDateSchema.nullable(),
    /** O que se paga; com mais de uma parcela, a soma delas. */
    amount: MoneyValueSchema.nullable(),
    /** (0.85.0) O total da nota, quando está impresso: pode ser diferente do valor a pagar. */
    documentTotal: MoneyValueSchema.nullable(),
    paymentCode: z.string().nullable(),
    categoryId: UuidSchema.nullable(),
    /** Parcelas da nota (duplicatas), quando há mais de uma. */
    installments: z.number().int().min(1).nullable(),
    /** (0.85.0) Os boletos ou as duplicatas, quando há mais de um: cada um com o vencimento, o valor e o código. */
    parcels: z.array(FinanceDocumentParcelSchema).max(60),
    /** (0.85.0) Campos lidos com dúvida: a tela pede a conferência. */
    uncertain: z.array(z.enum(FINANCE_DRAFT_FIELDS)),
    /** (0.85.0) O que está impresso e é diferente do código de pagamento (vale o do código). */
    conflicts: z.array(z.object({ field: z.enum(['dueOn', 'amount']), printed: z.string() })),
    /** (0.85.0) Quem paga, no documento: o CNPJ da unidade ativa, o de outra unidade da rede ou nenhum dos dois. */
    payer: z
      .object({
        cnpj: z.string().nullable(),
        name: z.string().nullable(),
        owner: z.enum(['active_unit', 'other_unit', 'other']),
        /** A unidade da rede com esse CNPJ, quando a pessoa a alcança. */
        unitId: UuidSchema.nullable(),
        unitName: z.string().nullable(),
      })
      .nullable(),
    /** (0.85.0) As páginas do arquivo e as que tiveram o texto lido. */
    pages: z.object({ total: z.number().int().min(0), read: z.number().int().min(0) }),
    method: z.enum(DOCUMENT_READING_METHODS),
    recurringMatch: z
      .object({
        recurringPayableId: UuidSchema,
        description: z.string(),
        title: z
          .object({
            id: UuidSchema,
            dueOn: IsoDateSchema,
            amount: MoneyValueSchema,
            version: z.number().int().min(1),
          })
          .nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'FinanceTitleDocumentDraft' });
export type FinanceTitleDocumentDraft = z.infer<typeof FinanceTitleDocumentDraftSchema>;

/**
 * (0.41.0, ADR-0037 etapa 2) `POST /stock/receipts/read-document` (`stock.receive` na unidade; corpo = o PDF ou a
 * foto da DANFE, cru, até 5 MB) → rascunho do RECEBIMENTO, quando não há o XML. Nada é gravado: a tela preenche o
 * formulário de sempre com `nfe` (o mesmo rascunho da leitura do XML) e a pessoa confere os lotes e salva pela rota
 * de sempre (`POST /stock/receipts`), que confere tudo de novo.
 * - A chave de acesso vem do texto do PDF (grátis, conferida pelos dígitos) ou da IA (só se passar nos dígitos); o
 *   número, a série e o emitente saem da chave.
 * - Os itens, os lotes, as validades e as duplicatas vêm da IA, conferidos aqui (lote normalizado, datas reais,
 *   quantidades e valores positivos).
 * - `productSuggestions`: para cada item, a apresentação do catálogo da rede com o mesmo GTIN, o mesmo registro na
 *   ANVISA ou o nome na descrição (só quando há uma só); nulo = a pessoa escolhe.
 */
export const StockReceiptDocumentDraftSchema = z
  .object({
    reading: DocumentReadingInfoSchema,
    nfe: NfeDraftSchema,
    productSuggestions: z.array(
      z.object({
        itemNumber: z.number().int().min(1),
        productId: UuidSchema.nullable(),
      }),
    ),
  })
  .meta({ id: 'StockReceiptDocumentDraft' });
export type StockReceiptDocumentDraft = z.infer<typeof StockReceiptDocumentDraftSchema>;

/**
 * `GET /finance/titles/read-document/status` (`finance.write`) e, desde a 0.41.0, `GET
 * /stock/receipts/read-document/status` (`stock.receive`): se a leitura por IA está ligada neste servidor, o limite do
 * mês da rede e quanto já foi usado (para a tela avisar antes).
 */
export const DocumentReadingStatusSchema = z
  .object({
    aiEnabled: z.boolean(),
    /** (0.85.0) O reconhecimento de texto em fotos e páginas escaneadas está ligado neste servidor. */
    ocrEnabled: z.boolean(),
    monthlyLimit: z.number().int().min(0),
    usedThisMonth: z.number().int().min(0),
    /** Custo estimado do mês, em dólares (`"1.23"`), para o administrador. */
    estimatedCostUsd: z.string().regex(/^\d+\.\d{2}$/),
  })
  .meta({ id: 'DocumentReadingStatus' });
export type DocumentReadingStatus = z.infer<typeof DocumentReadingStatusSchema>;
