// Referência: M13, ADR-0054.
//
// Envio do XML da NF-e à API, usado pelas telas que recebem o arquivo: Notas de entrada (`fiscal/data.ts`) e o
// recebimento e a transferência do estoque (`stock/data.ts`). A API lê o arquivo de novo, confere a autorização e o CNPJ
// da unidade, guarda o XML cifrado e os impostos de cada item. Enviar o mesmo arquivo de novo não duplica a nota.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { pathId, unitHeaders } from "@/lib/api/params";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData } from "@/lib/api/response";

/** `POST /fiscal/nfe-documents?unitId=` (`stock.receive`, `stock.transfer` ou `fiscal.write` na unidade). */
export async function uploadNfe(session: C.SessionContext, unitId: string, file: File): Promise<C.NfeDocumentStored> {
  if (file.size === 0 || file.size > C.NFE_DOCUMENT_MAX_BYTES)
    throw new ProblemError(
      problemFromCode("fiscal.nfe_file_invalid", {
        detail: file.size === 0 ? "O arquivo está vazio." : "O arquivo passa de 2 MB: não parece uma NF-e.",
      }),
    );
  return parseData(
    C.NfeDocumentStoredSchema,
    await browserApi.POST("/api/v1/fiscal/nfe-documents", {
      params: {
        query: { unitId: pathId(unitId) },
        header: { ...unitHeaders(session), "Content-Type": C.NFE_DOCUMENT_FILE_TYPE } as never,
      },
      // O corpo vai como os próprios bytes do arquivo.
      body: file as never,
      bodySerializer: (body: unknown) => body as Blob,
    }),
  );
}
