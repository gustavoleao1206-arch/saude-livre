// Referência: ADR-0071.
//
// Fachada dos BOLETOS VINCULADOS À NOTA (contratos 0.94.0). A conferência é um rascunho guardado no servidor: os arquivos,
// os boletos lidos e o que a pessoa corrigiu. Cada mudança devolve a prévia nova, calculada lá; a tela só mostra. Nada muda
// nas contas antes de `confirm`.
//
// - Os códigos de barras das páginas escaneadas são procurados AQUI, no navegador (`scanBoletoPages`), e entram na
//   conferência como linhas. O valor, o vencimento e os dígitos quem confere é a API.
// - O código, o CNPJ e o nome do arquivo vão só no corpo ou no cabeçalho próprio, nunca na URL, no console ou no storage.
//
// Nos testes de componente, `src/test/setup.ts` troca a fachada por `@/mocks/commerce/boletos`.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData, parseInput } from "@/lib/api/response";
import { storedFileName } from "./document-reading-data";
import { pdfPagePhotos, photoJpeg, photoPaymentCodes, readingPhoto } from "./documents/photo";

/** O que a conferência aceita, para o `accept` do campo de arquivo. */
export const BOLETO_INPUT_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp,.pdf,.jpg,.jpeg,.png,.webp";
/** A foto pode ser grande: a tela a reduz antes de enviar. */
const PHOTO_MAX_BYTES = 30 * 1024 * 1024;

const EXTENSION_TYPES: Readonly<Record<string, C.DocumentReadingFileType>> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};
const typeOf = (file: File): C.DocumentReadingFileType | null =>
  C.BOLETO_DRAFT_FILE_TYPES.find((t) => t === file.type) ??
  EXTENSION_TYPES[file.name.trim().toLowerCase().split(".").pop() ?? ""] ??
  null;

/** O problema do arquivo antes de enviar; nulo = pode entrar. */
export function boletoFileProblem(file: File): string | null {
  const type = typeOf(file);
  if (!type) return `${file.name}: use o PDF ou a foto (JPG, PNG ou WebP) do boleto.`;
  if (file.size === 0) return `${file.name}: o arquivo está vazio.`;
  if (type !== "application/pdf" && file.size > PHOTO_MAX_BYTES) return `${file.name}: a foto pode ter até 30 MB.`;
  if (type === "application/pdf" && file.size > C.BOLETO_DRAFT_FILE_MAX_BYTES)
    return `${file.name}: o PDF pode ter até 5 MB. Envie só as páginas dos boletos.`;
  return null;
}

export interface ScannedCode {
  readonly code: string;
  /** Nula quando o PDF não diz em que página a imagem está. */
  readonly page: number | null;
}
/** Procura os códigos de barras nas páginas escaneadas ou na foto. `onPage` avisa o andamento. */
export async function scanBoletoPages(
  file: Blob,
  pages: number,
  today: string,
  options: { readonly signal?: AbortSignal; readonly onPage?: (page: number, total: number) => void } = {},
): Promise<ScannedCode[]> {
  const found = new Map<string, ScannedCode>();
  try {
    if (file.type !== "application/pdf") {
      options.onPage?.(1, 1);
      for (const code of await photoPaymentCodes(file, today))
        found.set(code.digitableLine, { code: code.digitableLine, page: 1 });
      return [...found.values()];
    }
    const photos = pdfPagePhotos(new Uint8Array(await file.arrayBuffer()));
    for (const [i, photo] of photos.entries()) {
      if (options.signal?.aborted) break;
      options.onPage?.(i + 1, photos.length);
      for (const code of await photoPaymentCodes(new Blob([photo as BlobPart], { type: "image/jpeg" }), today))
        if (!found.has(code.digitableLine))
          // Uma imagem por página: a ordem delas é a das páginas. Fora disso, a página fica sem número, nunca adivinhada.
          found.set(code.digitableLine, { code: code.digitableLine, page: photos.length === pages ? i + 1 : null });
    }
  } catch {
    // Sem a leitura do navegador, a pessoa digita o código: o arquivo já está na conferência.
  }
  return [...found.values()];
}

export interface BoletosData {
  /** `GET /finance/boleto-drafts?unitId=`: as conferências abertas da unidade. */
  drafts(unitId: string): Promise<C.BoletoDraftListItem[]>;
  draft(id: string): Promise<C.BoletoDraft>;
  /** `POST /finance/boleto-drafts` → 201. Abre a conferência; com `targetId`, a partir da conta. */
  create(input: C.BoletoDraftCreateRequest): Promise<C.BoletoDraft>;
  /** `PUT /finance/boleto-drafts/:id`: guarda o que mudou e devolve a prévia nova. */
  update(id: string, input: C.BoletoDraftUpdateRequest): Promise<C.BoletoDraft>;
  /** `POST /finance/boleto-drafts/:id/files`: guarda e lê o arquivo; o mesmo arquivo não entra duas vezes. */
  addFile(id: string, file: File): Promise<C.BoletoDraft>;
  /** `DELETE …/files/:fileId`: tira o arquivo e os boletos que vieram dele. */
  removeFile(id: string, fileId: string, version: number): Promise<C.BoletoDraft>;
  file(id: string, fileId: string): Promise<Blob>;
  discard(id: string, version: number): Promise<C.BoletoDraft>;
  /** `POST …/confirm`: vincula os boletos das contas escolhidas, de uma vez; repetir devolve o mesmo resultado. */
  confirm(id: string, input: C.BoletoDraftConfirmRequest): Promise<C.BoletoDraft>;
  /** `POST /finance/boleto-targets`: a busca manual da conta. */
  targets(input: C.BoletoTargetSearchRequest): Promise<C.BoletoCandidate[]>;
  /** `GET /finance/titles/:id/obligation`: a compra inteira, por qualquer parcela. */
  obligation(titleId: string): Promise<C.FinanceObligation>;
  schedule(titleId: string, input: C.FinanceTitleScheduleRequest): Promise<C.FinanceObligation>;
  undo(operationId: string, input: C.FinanceTitleOperationUndoRequest): Promise<C.FinanceObligation>;
  removeBoleto(id: string, input: C.FinanceBoletoRemovalRequest): Promise<C.FinanceObligation>;
  replaceBoleto(id: string, input: C.FinanceBoletoReplacementRequest): Promise<C.FinanceObligation>;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createBoletosData(session: C.SessionContext): BoletosData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ path: { id: pathId(id) }, header });
  const once = (id: string) => ({ path: { id: pathId(id) }, header: creationHeaders(session) });
  const draftOf = (result: Parameters<typeof parseData>[1]) => parseData(C.BoletoDraftSchema, result);
  const obligationOf = (result: Parameters<typeof parseData>[1]) => parseData(C.FinanceObligationSchema, result);
  return {
    drafts: async (unitId) =>
      parseData(
        C.BoletoDraftListSchema,
        await browserApi.GET("/api/v1/finance/boleto-drafts", {
          params: { query: queryOf(C.BoletoDraftListQuerySchema, { unitId }), header },
        }),
      ).items,
    draft: async (id) => draftOf(await browserApi.GET("/api/v1/finance/boleto-drafts/{id}", { params: byId(id) })),
    create: async (input) =>
      draftOf(
        await browserApi.POST("/api/v1/finance/boleto-drafts", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.BoletoDraftCreateRequestSchema, input),
        }),
      ),
    update: async (id, input) =>
      draftOf(
        await browserApi.PUT("/api/v1/finance/boleto-drafts/{id}", {
          params: byId(id),
          body: parseInput(C.BoletoDraftUpdateRequestSchema, input),
        }),
      ),
    addFile: async (id, file) => {
      const type = typeOf(file);
      if (!type || boletoFileProblem(file)) throw new ProblemError(problemFromCode("finance.attachment_invalid"));
      let body: Blob = file;
      if (file.size > C.BOLETO_DRAFT_FILE_MAX_BYTES) {
        const photo = await readingPhoto(file);
        const reduced = photo && (await photoJpeg(photo, false));
        if (!reduced) throw new ProblemError(problemFromCode("finance.attachment_invalid"));
        body = reduced;
      }
      const { "Idempotency-Key": key } = creationHeaders(session);
      return draftOf(
        await browserApi.POST("/api/v1/finance/boleto-drafts/{id}/files", {
          params: {
            path: { id: pathId(id) },
            header: {
              ...header,
              "Content-Type": body === file ? type : "image/jpeg",
              [C.FINANCE_TITLE_FILE_NAME_HEADER]: encodeURIComponent(storedFileName(file.name)),
            } as never,
          },
          // O corpo vai como os próprios bytes do arquivo.
          body: body as never,
          bodySerializer: (value: unknown) => value as Blob,
          // Depois do middleware da intenção, que leria os bytes como texto e estragaria o arquivo.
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
    removeFile: async (id, fileId, version) =>
      draftOf(
        await browserApi.DELETE("/api/v1/finance/boleto-drafts/{id}/files/{fileId}", {
          params: { path: { id: pathId(id), fileId: pathId(fileId) }, query: { version }, header },
        }),
      ),
    file: async (id, fileId) => {
      const result = await browserApi.GET("/api/v1/finance/boleto-drafts/{id}/files/{fileId}/file", {
        params: { path: { id: pathId(id), fileId: pathId(fileId) }, header },
        parseAs: "blob",
      });
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      return result.data;
    },
    discard: async (id, version) =>
      draftOf(
        await browserApi.POST("/api/v1/finance/boleto-drafts/{id}/discard", {
          params: once(id),
          body: { version },
        }),
      ),
    confirm: async (id, input) =>
      draftOf(
        await browserApi.POST("/api/v1/finance/boleto-drafts/{id}/confirm", {
          params: once(id),
          body: parseInput(C.BoletoDraftConfirmRequestSchema, input),
        }),
      ),
    targets: async (input) =>
      parseData(
        C.BoletoCandidateListSchema,
        await browserApi.POST("/api/v1/finance/boleto-targets", {
          params: { header },
          body: parseInput(C.BoletoTargetSearchRequestSchema, input),
        }),
      ).items,
    obligation: async (titleId) =>
      obligationOf(await browserApi.GET("/api/v1/finance/titles/{id}/obligation", { params: byId(titleId) })),
    schedule: async (titleId, input) =>
      obligationOf(
        await browserApi.POST("/api/v1/finance/titles/{id}/schedule", {
          params: once(titleId),
          body: parseInput(C.FinanceTitleScheduleRequestSchema, input),
        }),
      ),
    undo: async (operationId, input) =>
      obligationOf(
        await browserApi.POST("/api/v1/finance/title-operations/{id}/undo", {
          params: once(operationId),
          body: parseInput(C.FinanceTitleOperationUndoRequestSchema, input),
        }),
      ),
    removeBoleto: async (id, input) =>
      obligationOf(
        await browserApi.POST("/api/v1/finance/boletos/{id}/removal", {
          params: once(id),
          body: parseInput(C.FinanceBoletoRemovalRequestSchema, input),
        }),
      ),
    replaceBoleto: async (id, input) =>
      obligationOf(
        await browserApi.POST("/api/v1/finance/boletos/{id}/replacement", {
          params: once(id),
          body: parseInput(C.FinanceBoletoReplacementRequestSchema, input),
        }),
      ),
  };
}
