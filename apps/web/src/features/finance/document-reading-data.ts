// Referência: ADR-0037.
//
// Fachada da LEITURA DE DOCUMENTOS das contas a pagar ("o operador digita o mínimo possível"):
// - PDF ou foto (JPG, PNG, WebP, até 5 MB): vai à API como os próprios bytes (`POST /finance/titles/read-document`),
//   que lê o texto de graça e, quando falta algo, usa a IA (com limite e custo na rede). Volta um RASCUNHO: nada é
//   gravado; a tela abre o lançamento preenchido e a pessoa confere e salva pela rota de sempre.
// - XML da NF-e: lido AQUI, no navegador, sem custo e sem ir à API (o mesmo leitor do recebimento de estoque).
// - Foto e página escaneada: o código de barras do boleto é procurado AQUI também (leitor próprio, `documents/barcode`, em
//   qualquer navegador). O código achado e conferido pelos dígitos vale mais que o da API (`withPaymentCodes`).
// - (ADR-0064) A foto grande é reduzida aqui antes de enviar, e `documentMatches`, `linkDocument` e os arquivos guardados
//   ligam o documento à conta que já existe.
// - `GET /finance/titles/read-document/status`: se a IA está ligada, o limite do mês da rede e o uso.
//
// Nenhum dado do documento vai para console, storage ou URL. Nos testes de componente, troque esta fachada no próprio
// arquivo: `vi.mock("@/features/finance/document-reading-data", …)`.
import * as C from "@sl/contracts";
import { emptyFinanceDraft } from "./documents/empty-draft";
import { browserApi } from "@/lib/api/browser";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData, parseInput } from "@/lib/api/response";
import { creationHeaders, unitHeaders } from "@/lib/api/params";
import { NfeXmlError, readNfeFile } from "@/lib/nfe/read-nfe-xml";
import { pdfPaymentCodes, photoJpeg, photoPaymentCodes, readingPhoto, sha256Hex } from "./documents/photo";
import { uploadFetch } from "./documents/upload";

/** O que o botão "Ler documento" aceita, para o `accept` do `<input type="file">`. */
export { emptyFinanceDraft };

export const DOCUMENT_INPUT_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.xml,application/pdf,image/jpeg,image/png,image/webp";
/** A foto pode ser grande: a tela a reduz antes de enviar. */
export const DOCUMENT_PHOTO_MAX_BYTES = 30 * 1024 * 1024;

const EXTENSION_TYPES: Readonly<Record<string, C.DocumentReadingFileType>> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/** Como o arquivo é lido: pela API (PDF ou foto, com o `Content-Type`) ou aqui (XML da NF-e); nulo = não aceito. */
export function documentFileKind(
  file: File,
): { readonly kind: "api"; readonly type: C.DocumentReadingFileType } | { readonly kind: "nfe_xml" } | null {
  const extension = file.name.trim().toLowerCase().split(".").pop() ?? "";
  if (extension === "xml" || file.type === "text/xml" || file.type === "application/xml") return { kind: "nfe_xml" };
  const byType = (C.DOCUMENT_READING_FILE_TYPES as readonly string[]).includes(file.type)
    ? (file.type as C.DocumentReadingFileType)
    : null;
  const type = byType ?? EXTENSION_TYPES[extension] ?? null;
  return type ? { kind: "api", type } : null;
}

/** O problema do arquivo antes de enviar (para a tela avisar sem esperar a rede); nulo = pode ler. */
export function documentFileProblem(file: File): string | null {
  const kind = documentFileKind(file);
  if (!kind) return "Use o PDF, a foto (JPG, PNG ou WebP) ou o XML da nota.";
  if (file.size === 0) return "O arquivo está vazio.";
  const photo = kind.kind === "api" && kind.type !== "application/pdf";
  if (photo && file.size > DOCUMENT_PHOTO_MAX_BYTES) return "A foto pode ter até 30 MB. Tire a foto de novo.";
  if (!photo && file.size > C.DOCUMENT_READING_MAX_BYTES)
    return "O arquivo pode ter até 5 MB. Envie só as páginas da conta ou uma foto.";
  return null;
}

const sumOf = (amounts: readonly string[]) =>
  C.centsToMoney(amounts.reduce((total, amount) => total + C.moneyToCents(amount), 0n));

/** As parcelas do documento no rascunho: o valor é a soma, e o vencimento, o da primeira. */
export function withParcels(
  draft: C.FinanceTitleDocumentDraft,
  parcels: readonly C.FinanceDocumentParcel[],
): C.FinanceTitleDocumentDraft {
  const sorted = [...parcels].sort((a, b) => (a.dueOn ?? "9999").localeCompare(b.dueOn ?? "9999"));
  const amounts = sorted.flatMap((p) => p.amount ?? []);
  const filled = new Set(draft.filled);
  filled.delete("paymentCode");
  if (amounts.length === sorted.length) filled.add("amount");
  if (sorted[0]?.dueOn) filled.add("dueOn");
  return {
    ...draft,
    filled: C.FINANCE_DRAFT_FIELDS.filter((f) => filled.has(f)),
    parcels: sorted,
    installments: sorted.length,
    paymentCode: null,
    amount: amounts.length === sorted.length ? sumOf(amounts) : draft.amount,
    dueOn: sorted[0]?.dueOn ?? draft.dueOn,
  };
}

/**
 * O rascunho da conta a pagar a partir do XML da NF-e (lido no navegador). Com uma duplicata, o vencimento e o valor são
 * os dela; com mais, cada uma vira uma parcela e o valor é a soma. Sem duplicata, o total da nota, sem vencimento. O
 * fornecedor vem só com o CNPJ e o nome: use `matchSupplier` com a lista que a tela já carregou.
 */
export function financeDraftFromNfe(nfe: C.NfeDraft): C.FinanceTitleDocumentDraft {
  const draft = emptyFinanceDraft({ source: "local", kind: "nfe", warnings: [] });
  const first = nfe.installments[0] ?? null;
  const filled = new Set<C.FinanceDraftField>(["supplier", "documentNumber", "description", "amount", "series"]);
  draft.supplier = {
    supplierId: null,
    name: nfe.issuerName || null,
    cnpj: nfe.issuerCnpj || null,
    cpfMasked: null,
  };
  draft.documentNumber = String(nfe.number);
  draft.series = String(nfe.series);
  draft.description = `Nota fiscal ${String(nfe.number)}`;
  draft.amount = first?.amount ?? nfe.total;
  draft.documentTotal = nfe.total;
  if (nfe.issuedOn) {
    draft.issuedOn = nfe.issuedOn;
    filled.add("issuedOn");
  }
  if (first?.dueOn) {
    draft.dueOn = first.dueOn;
    filled.add("dueOn");
  }
  draft.filled = C.FINANCE_DRAFT_FIELDS.filter((f) => filled.has(f));
  if (nfe.installments.length < 2) return draft;
  const parcels = nfe.installments.map((p) => ({ dueOn: p.dueOn, amount: p.amount, paymentCode: null }));
  draft.reading.warnings.push("several_installments");
  if (nfe.total && sumOf(parcels.map((p) => p.amount)) !== nfe.total)
    draft.reading.warnings.push("parcels_total_differs");
  return withParcels(draft, parcels);
}

/**
 * Liga o fornecedor do rascunho ao cadastro, pelo CNPJ, com a lista que a tela já carregou (sem chamada nova). Sem
 * cadastro, mantém o CNPJ e o nome lidos e acrescenta o aviso `supplier_not_registered`.
 */
export function matchSupplier(
  draft: C.FinanceTitleDocumentDraft,
  suppliers: readonly { readonly id: string; readonly cnpj: string; readonly status: C.ActiveStatus }[],
): C.FinanceTitleDocumentDraft {
  const cnpj = draft.supplier?.cnpj ?? null;
  if (!draft.supplier || !cnpj || draft.supplier.supplierId) return draft;
  const found = suppliers.find((s) => s.cnpj === cnpj && s.status === "active");
  const warnings = draft.reading.warnings.filter((w) => w !== "supplier_not_registered");
  return {
    ...draft,
    supplier: { ...draft.supplier, supplierId: found?.id ?? null },
    reading: { ...draft.reading, warnings: found ? warnings : [...warnings, "supplier_not_registered"] },
  };
}

/**
 * Põe no rascunho o código de pagamento lido na tela (câmera, leitor de código de barras ou colado), já conferido por
 * `parsePaymentCode`. O código vale mais: o valor e o vencimento dele substituem os lidos (com o aviso quando eram
 * diferentes), e o aviso `code_invalid` sai.
 */
export function withPaymentCode(
  draft: C.FinanceTitleDocumentDraft,
  code: C.PaymentCodeOk,
): C.FinanceTitleDocumentDraft {
  const warnings = new Set<C.DocumentReadingWarning>(
    draft.reading.warnings.filter((w) => w !== "code_invalid" && w !== "nothing_found"),
  );
  const filled = new Set(draft.filled).add("paymentCode");
  let { amount, dueOn } = draft;
  if (code.amount) {
    if (amount && amount !== code.amount) warnings.add("amount_from_code");
    amount = code.amount;
    filled.add("amount");
  }
  if (code.dueOn) {
    if (dueOn && dueOn !== code.dueOn) warnings.add("due_date_from_code");
    dueOn = code.dueOn;
    filled.add("dueOn");
  }
  const kind: C.DocumentKind = code.kind === "boleto" ? "boleto" : "utility_bill";
  return {
    ...draft,
    reading: {
      ...draft.reading,
      kind: draft.reading.kind === "other" ? kind : draft.reading.kind,
      warnings: C.DOCUMENT_READING_WARNINGS.filter((w) => warnings.has(w)),
    },
    filled: C.FINANCE_DRAFT_FIELDS.filter((f) => filled.has(f)),
    paymentCode: code.digitableLine,
    amount,
    dueOn,
  };
}

/** Os códigos achados na imagem: um só completa a conta; mais de um são as parcelas dela. */
export function withPaymentCodes(
  draft: C.FinanceTitleDocumentDraft,
  codes: readonly C.PaymentCodeOk[],
): C.FinanceTitleDocumentDraft {
  if (codes.length === 0 || draft.parcels.length > 0) return draft;
  if (codes.length === 1) return withPaymentCode(draft, codes[0]!);
  const warnings = new Set<C.DocumentReadingWarning>(
    draft.reading.warnings.filter((w) => w !== "code_invalid" && w !== "nothing_found"),
  );
  warnings.add("several_payment_codes");
  return withParcels(
    {
      ...draft,
      reading: {
        ...draft.reading,
        kind: "boleto",
        warnings: C.DOCUMENT_READING_WARNINGS.filter((w) => warnings.has(w)),
      },
    },
    codes.map((c) => ({ dueOn: c.dueOn, amount: c.amount, paymentCode: c.digitableLine })),
  );
}

// ---------------------------------------------------------------- a API

/** `sending`: preparando e enviando o arquivo; `reading`: a API já recebeu tudo e está lendo. */
export type DocumentReadingStage = "sending" | "reading";
/** A tela nunca espera para sempre: um pouco acima do prazo da API (25 s) e do proxy (30 s). */
const READING_TIMEOUT_MS = 40_000;

/** O arquivo escolhido, pronto para guardar na conta: a foto acima do limite vai reduzida. */
export interface StoredDocument {
  readonly file: File;
  readonly sha256: string | null;
}

export interface DocumentReadingData {
  /**
   * Lê o documento e devolve o rascunho da conta a pagar (nada é gravado):
   * - PDF ou foto: `POST /finance/titles/read-document`, na unidade ativa (`finance.write` nela). A foto é aberta na
   *   posição certa e reduzida aqui. Na foto e na página escaneada, o código de barras achado no navegador vale mais.
   *   Erros: `document.file_invalid` (422), `validation_failed` (a unidade ativa sem `finance.write`), 413.
   * - XML da NF-e: lido aqui (`financeDraftFromNfe`); XML que não é NF-e vira `document.file_invalid` com o motivo.
   * Depois, ligue o fornecedor com `matchSupplier` (o PDF e a foto já vêm ligados pela API; o XML, não).
   */
  read(
    file: File,
    options?: {
      readonly onStage?: (stage: DocumentReadingStage) => void;
      readonly signal?: AbortSignal;
      /** O reconhecimento de texto está ligado no servidor: a foto vai clareada. */
      readonly ocr?: boolean;
    },
  ): Promise<C.FinanceTitleDocumentDraft>;
  /** `GET /finance/titles/read-document/status` (`finance.write`). */
  status(): Promise<C.DocumentReadingStatus>;
  /** O arquivo que fica guardado e o resumo dele. */
  toStore(file: File): Promise<StoredDocument>;
  /** `POST /finance/titles/document-matches`: as contas a pagar que podem ser as deste documento. Só leitura. */
  matches(input: C.FinanceDocumentMatchRequest): Promise<C.FinanceDocumentMatch[]>;
  /** `POST /finance/titles/link-document`: completa a conta que já existe, ou a divide nas parcelas do documento. */
  link(input: C.FinanceTitleLinkDocumentRequest): Promise<C.FinanceTitleListItem[]>;
  /** `GET /finance/titles/:id/attachments` (`finance.read` na unidade da conta). */
  attachments(titleId: string): Promise<C.FinanceTitleAttachment[]>;
  /** `POST /finance/titles/:id/attachments`: guarda o arquivo na conta; o mesmo arquivo não entra duas vezes. */
  attach(titleId: string, file: File): Promise<C.FinanceTitleAttachment>;
  /** `GET /finance/titles/attachments/:id/file`: o arquivo guardado, com o tipo que a API conferiu. */
  attachmentFile(id: string): Promise<Blob>;
}

/** O nome enviado: sem caracteres de controle nem pasta, com até 120 caracteres e a extensão. */
export function storedFileName(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f\\/]/g, " ").trim() || "documento";
  if (clean.length <= 120) return clean;
  const extension = /\.[A-Za-z0-9]{1,5}$/.exec(clean)?.[0] ?? "";
  return clean.slice(0, 120 - extension.length) + extension;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createDocumentReadingData(session: C.SessionContext): DocumentReadingData {
  const header = unitHeaders(session);
  const invalid = (detail: string) => new ProblemError(problemFromCode("document.file_invalid", { detail }));
  const today = () => new Date().toISOString().slice(0, 10);
  const once = () => ({ header: creationHeaders(session) });

  const readByApi = async (
    body: Blob,
    type: C.DocumentReadingFileType,
    options: Parameters<DocumentReadingData["read"]>[1] = {},
  ) =>
    parseData(
      C.FinanceTitleDocumentDraftSchema,
      await browserApi.POST("/api/v1/finance/titles/read-document", {
        params: { header: { ...header, "Content-Type": type } as never },
        // O corpo vai como os próprios bytes do arquivo.
        body: body as never,
        bodySerializer: (value: unknown) => value as Blob,
        signal: AbortSignal.any([AbortSignal.timeout(READING_TIMEOUT_MS), ...(options.signal ? [options.signal] : [])]),
        // Com as etapas na tela, o envio avisa quando o último byte saiu.
        ...(options.onStage ? { fetch: uploadFetch(() => options.onStage?.("reading")) } : {}),
      }),
    );

  return {
    read: async (file, options = {}) => {
      const problem = documentFileProblem(file);
      if (problem) throw invalid(problem);
      const kind = documentFileKind(file)!;
      options.onStage?.("sending");
      if (kind.kind === "nfe_xml") {
        try {
          return financeDraftFromNfe(await readNfeFile(file));
        } catch (error) {
          if (error instanceof NfeXmlError) throw invalid(error.message);
          throw error;
        }
      }
      if (kind.type === "application/pdf") {
        const draft = await readByApi(file, kind.type, options);
        // A página escaneada não tem texto: o código de barras dela é lido aqui.
        const scanned = !draft.paymentCode && draft.parcels.length === 0 && draft.pages.read < draft.pages.total;
        return scanned ? withPaymentCodes(draft, await pdfPaymentCodes(file, today())) : draft;
      }
      const codes = photoPaymentCodes(file, today());
      const photo = typeof createImageBitmap === "function" ? await readingPhoto(file) : null;
      const reduced = photo ? await photoJpeg(photo, !!options.ocr) : null;
      if (!reduced && file.size > C.DOCUMENT_READING_MAX_BYTES)
        throw invalid("Não foi possível abrir esta foto. Tire outra ou envie o PDF.");
      const draft = await readByApi(reduced ?? file, reduced ? "image/jpeg" : kind.type, options);
      return withPaymentCodes(draft, await codes);
    },
    status: async () =>
      parseData(
        C.DocumentReadingStatusSchema,
        await browserApi.GET("/api/v1/finance/titles/read-document/status", { params: { header } }),
      ),
    toStore: async (file) => {
      let stored = file;
      if (file.size > C.FINANCE_TITLE_FILE_MAX_BYTES) {
        const photo = await readingPhoto(file);
        const reduced = photo && (await photoJpeg(photo, false));
        if (!reduced) throw new ProblemError(problemFromCode("finance.attachment_invalid"));
        stored = new File([reduced], file.name.replace(/\.[^.]*$/, "") + ".jpg", { type: "image/jpeg" });
      }
      return { file: stored, sha256: await sha256Hex(stored) };
    },
    matches: async (input) =>
      parseData(
        C.FinanceDocumentMatchListSchema,
        await browserApi.POST("/api/v1/finance/titles/document-matches", {
          params: { header },
          body: parseInput(C.FinanceDocumentMatchRequestSchema, input),
        }),
      ).items,
    link: async (input) =>
      parseData(
        C.FinanceTitleListSchema,
        await browserApi.POST("/api/v1/finance/titles/link-document", {
          params: once(),
          body: parseInput(C.FinanceTitleLinkDocumentRequestSchema, input),
        }),
      ).items,
    attachments: async (titleId) =>
      parseData(
        C.FinanceTitleAttachmentListSchema,
        await browserApi.GET("/api/v1/finance/titles/{id}/attachments", { params: { path: { id: titleId }, header } }),
      ).items,
    attach: async (titleId, file) => {
      const kind = documentFileKind(file);
      if (!kind || file.size === 0 || file.size > C.FINANCE_TITLE_FILE_MAX_BYTES)
        throw new ProblemError(problemFromCode("finance.attachment_invalid"));
      const { "Idempotency-Key": key } = creationHeaders(session);
      const name = encodeURIComponent(storedFileName(file.name));
      return parseData(
        C.FinanceTitleAttachmentSchema,
        await browserApi.POST("/api/v1/finance/titles/{id}/attachments", {
          params: {
            path: { id: titleId },
            header: {
              ...header,
              "Content-Type": kind.kind === "nfe_xml" ? "application/xml" : kind.type,
              [C.FINANCE_TITLE_FILE_NAME_HEADER]: name,
            } as never,
          },
          body: file as never,
          bodySerializer: (value: unknown) => value as Blob,
          // Depois do middleware da intenção, que leria os bytes como texto (o mesmo cuidado dos arquivos do estoque).
          middleware: [
            {
              onRequest({ request }) {
                request.headers.set("Idempotency-Key", key);
                return request;
              },
            },
          ],
        }),
      );
    },
    attachmentFile: async (id) => {
      const result = await browserApi.GET("/api/v1/finance/titles/attachments/{id}/file", {
        params: { path: { id }, header },
        parseAs: "blob",
      });
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      return result.data;
    },
  };
}
