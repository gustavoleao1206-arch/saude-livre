// Referência: ADR-0037.
//
// Fachada da LEITURA DE DOCUMENTOS das contas a pagar ("o operador digita o mínimo possível"):
// - PDF ou foto (JPG, PNG, WebP, até 5 MB): vai à API como os próprios bytes (`POST /finance/titles/read-document`),
//   que lê o texto de graça e, quando falta algo, usa a IA (com limite e custo na rede). Volta um RASCUNHO: nada é
//   gravado; a tela abre o lançamento preenchido e a pessoa confere e salva pela rota de sempre.
// - XML da NF-e: lido AQUI, no navegador, sem custo e sem ir à API (o mesmo leitor do recebimento de estoque).
// - Foto: o código de barras do boleto é procurado AQUI também (`BarcodeDetector`, quando o navegador tem). O código
//   achado e conferido pelos dígitos vale mais que o da API (`withPaymentCode`). Desde a ADR-0064 a API lê o código da
//   foto por conta própria, de graça: no Safari e no Firefox, que não têm o `BarcodeDetector`, é de lá que ele vem.
// - `GET /finance/titles/read-document/status`: se a IA está ligada, o limite do mês da rede e o uso.
//
// Nenhum dado do documento vai para console, storage ou URL. Nos testes de componente, troque esta fachada no próprio
// arquivo: `vi.mock("@/features/finance/document-reading-data", …)`.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { unitHeaders } from "@/lib/api/params";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData } from "@/lib/api/response";
import { NfeXmlError, readNfeFile } from "@/lib/nfe/read-nfe-xml";

/** O que o botão "Ler documento" aceita, para o `accept` do `<input type="file">`. */
export const DOCUMENT_INPUT_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.xml,application/pdf,image/jpeg,image/png,image/webp";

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
  if (kind.kind === "api" && file.size > C.DOCUMENT_READING_MAX_BYTES)
    return "O arquivo pode ter até 5 MB. Tire a foto de novo ou envie o PDF.";
  return null;
}

/** O rascunho vazio, para a leitura do XML e para o "preencher à mão". */
export function emptyFinanceDraft(reading: C.DocumentReadingInfo): C.FinanceTitleDocumentDraft {
  return {
    reading,
    filled: [],
    supplier: null,
    documentNumber: null,
    description: null,
    dueOn: null,
    amount: null,
    paymentCode: null,
    categoryId: null,
    installments: null,
    recurringMatch: null,
  };
}

/**
 * O rascunho da conta a pagar a partir do XML da NF-e (lido no navegador). O vencimento e o valor são os da primeira
 * duplicata (com mais de uma, o aviso `several_installments` e `installments`); sem duplicata, o total da nota, sem
 * vencimento. O fornecedor vem só com o CNPJ e o nome: use `matchSupplier` com a lista que a tela já carregou.
 */
export function financeDraftFromNfe(nfe: C.NfeDraft): C.FinanceTitleDocumentDraft {
  const draft = emptyFinanceDraft({ source: "local", kind: "nfe", warnings: [] });
  const first = nfe.installments[0] ?? null;
  const filled = new Set<C.FinanceDraftField>(["supplier", "documentNumber", "description", "amount"]);
  draft.supplier = { supplierId: null, name: nfe.issuerName || null, cnpj: nfe.issuerCnpj || null };
  draft.documentNumber = String(nfe.number);
  draft.description = `Nota fiscal ${String(nfe.number)}`;
  draft.amount = first?.amount ?? nfe.total;
  if (first?.dueOn) {
    draft.dueOn = first.dueOn;
    filled.add("dueOn");
  }
  if (nfe.installments.length > 1) {
    draft.installments = nfe.installments.length;
    draft.reading.warnings.push("several_installments");
  }
  draft.filled = C.FINANCE_DRAFT_FIELDS.filter((f) => filled.has(f));
  return draft;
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

// ---------------------------------------------------------------- código de barras na foto (navegador)

interface DetectedBarcode {
  readonly rawValue: string;
}
interface BarcodeDetectorLike {
  detect(image: ImageBitmapSource): Promise<readonly DetectedBarcode[]>;
}
type BarcodeDetectorConstructor = new (options: { formats: string[] }) => BarcodeDetectorLike;

/** O navegador tem o leitor de código de barras (Chrome e Edge no Android e no computador; o Safari, não). */
export const canDetectBarcodes = (): boolean =>
  typeof globalThis !== "undefined" && "BarcodeDetector" in globalThis && "createImageBitmap" in globalThis;

/**
 * Procura o código de barras do boleto (Intercalado 2 de 5) numa foto e devolve o primeiro que passa pelos dígitos
 * verificadores, ou nulo (sem leitor no navegador, sem código ou código errado). Nunca lança: a leitura pela API
 * continua de qualquer forma.
 */
export async function detectPaymentCode(file: Blob, today: string): Promise<C.PaymentCodeOk | null> {
  if (!canDetectBarcodes()) return null;
  try {
    const Detector = (globalThis as unknown as { BarcodeDetector: BarcodeDetectorConstructor }).BarcodeDetector;
    const bitmap = await createImageBitmap(file);
    try {
      const codes = await new Detector({ formats: ["itf"] }).detect(bitmap);
      for (const { rawValue } of codes) {
        const parsed = C.parsePaymentCode(rawValue, today);
        if (parsed.ok) return parsed;
      }
      return null;
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- a API

export interface DocumentReadingData {
  /**
   * Lê o documento e devolve o rascunho da conta a pagar (nada é gravado):
   * - PDF ou foto: `POST /finance/titles/read-document`, na unidade ativa (`finance.write` nela). Na foto, o código de
   *   barras achado no navegador vale mais (`withPaymentCode`). Erros: `document.file_invalid` (422),
   *   `validation_failed` (a unidade ativa sem `finance.write`), 413 (grande demais).
   * - XML da NF-e: lido aqui (`financeDraftFromNfe`); XML que não é NF-e vira `document.file_invalid` com o motivo.
   * Depois, ligue o fornecedor com `matchSupplier` (o PDF e a foto já vêm ligados pela API; o XML, não).
   */
  read(file: File): Promise<C.FinanceTitleDocumentDraft>;
  /** `GET /finance/titles/read-document/status` (`finance.write`). */
  status(): Promise<C.DocumentReadingStatus>;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createDocumentReadingData(session: C.SessionContext): DocumentReadingData {
  const header = unitHeaders(session);
  const invalid = (detail: string) => new ProblemError(problemFromCode("document.file_invalid", { detail }));
  const today = () => new Date().toISOString().slice(0, 10);
  return {
    read: async (file) => {
      const problem = documentFileProblem(file);
      if (problem) throw invalid(problem);
      const kind = documentFileKind(file)!;
      if (kind.kind === "nfe_xml") {
        try {
          return financeDraftFromNfe(await readNfeFile(file));
        } catch (error) {
          if (error instanceof NfeXmlError) throw invalid(error.message);
          throw error;
        }
      }
      const [draft, code] = await Promise.all([
        (async () =>
          parseData(
            C.FinanceTitleDocumentDraftSchema,
            await browserApi.POST("/api/v1/finance/titles/read-document", {
              params: { header: { ...header, "Content-Type": kind.type } as never },
              // O corpo vai como os próprios bytes do arquivo.
              body: file as never,
              bodySerializer: (body: unknown) => body as Blob,
            }),
          ))(),
        kind.type === "application/pdf" ? Promise.resolve(null) : detectPaymentCode(file, today()),
      ]);
      return code ? withPaymentCode(draft, code) : draft;
    },
    status: async () =>
      parseData(
        C.DocumentReadingStatusSchema,
        await browserApi.GET("/api/v1/finance/titles/read-document/status", { params: { header } }),
      ),
  };
}
