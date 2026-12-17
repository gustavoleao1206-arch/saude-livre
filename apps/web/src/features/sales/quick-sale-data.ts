import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";
import { ProblemError, problemFromCode } from "@/lib/api/problem";

export async function saleContext(session: C.SessionContext, personId?: string) {
  const context = parseData(
    C.SaleContextSchema,
    await browserApi.POST("/api/v1/sales/context", {
      params: { header: unitHeaders(session) },
      body: parseInput(C.SaleContextRequestSchema, { unitId: session.activeUnitId, personId }),
    }),
  );
  if (context.unitId !== session.activeUnitId) throw new ProblemError(problemFromCode("resource.not_found"));
  return context;
}

// Se a resposta da primeira gravação se perder, repetir o MESMO pedido com a MESMA chave.
export async function createDraft(session: C.SessionContext, input: C.SaleCreateRequest, key: string) {
  return parseData(
    C.SaleSchema,
    await browserApi.POST("/api/v1/sales", {
      params: { header: { ...unitHeaders(session), "Idempotency-Key": key } },
      body: parseInput(C.SaleCreateRequestSchema, input),
    }),
  );
}
