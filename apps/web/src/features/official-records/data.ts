// Referência: M08, ADR-0066.
//
// Fachada da tela nova do Envio ao DATASUS. O nome digitado na busca vai no corpo, nunca no endereço. A lista e o painel
// são leituras auditadas: a atualização automática consulta só os totais, e a lista volta a ser lida quando eles mudam.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { idempotencyKey } from "@/lib/api/idempotency";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData, parseInput } from "@/lib/api/response";

export interface OfficialRecordsData {
  /** `POST /official-records/overview` (`applications.read`): totais, conexão e a última confirmação. */
  overview(filter: C.OfficialRecordOverviewRequest): Promise<C.OfficialRecordOverview>;
  /** `POST /official-records/applications/search` (`applications.read`; auditada): uma linha por aplicação. */
  search(filter: C.OfficialRecordSearchRequest): Promise<C.OfficialRecordApplicationPage>;
  /** `GET /official-records/applications/:id` (`applications.read` na unidade da aplicação; auditada). */
  detail(applicationId: string): Promise<C.OfficialRecordDetail>;
  /** `POST …/:id/resume` (`applications.write`): devolve à fila ou antecipa a consulta. */
  resume(applicationId: string, mode: "retry" | "check"): Promise<C.OfficialRecordDetail>;
  /** `POST /official-records/resume` (`applications.write`): o que parou, em lote, de uma unidade. */
  resumeBatch(input: C.OfficialRecordResumeBatchRequest): Promise<C.OfficialRecordResumeBatchResponse>;
  /** `POST …/:id/decision` (`applications.reverse`): retificar, excluir, manter, registrada por outra via ou liberar. */
  decide(applicationId: string, input: C.OfficialRecordDecisionRequest): Promise<C.OfficialRecordDetail>;
  /** `POST /official-records/external` (`applications.reverse`): as anteriores ao início, em lote. */
  markExternal(input: C.OfficialRecordExternalBatchRequest): Promise<C.OfficialRecordExternalBatchResponse>;
  /** `GET /official-records/settings` (`admin.units.manage`): nenhum segredo, só a validade do certificado. */
  settings(): Promise<C.OfficialRecordSettings>;
  /** `PUT /official-records/settings/:unitId` (`admin.units.manage`). */
  saveSettings(unitId: string, input: C.OfficialRecordSettingsUpdate): Promise<C.OfficialRecordUnitSettings>;
  /** `POST …/:unitId/test` (`admin.units.manage`): entra na RNDS e lê a descrição do serviço. Não cria registro. */
  testConnection(unitId: string): Promise<C.OfficialRecordConnectionTest>;
}

function uuid(id: string): string {
  if (!C.UuidSchema.safeParse(id).success) throw new ProblemError(problemFromCode("resource.not_found"));
  return id;
}

export function createOfficialRecordsData(session: C.SessionContext): OfficialRecordsData {
  const unit = { "x-unit-id": session.activeUnitId };
  const creation = () => ({ ...unit, "Idempotency-Key": idempotencyKey() });
  return {
    overview: async (filter) =>
      parseData(
        C.OfficialRecordOverviewSchema,
        await browserApi.POST("/api/v1/official-records/overview", {
          params: { header: unit },
          body: parseInput(C.OfficialRecordOverviewRequestSchema, filter),
        }),
      ),
    search: async (filter) =>
      parseData(
        C.OfficialRecordApplicationPageSchema,
        await browserApi.POST("/api/v1/official-records/applications/search", {
          params: { header: unit },
          body: parseInput(C.OfficialRecordSearchRequestSchema, filter),
        }),
      ),
    detail: async (id) =>
      parseData(
        C.OfficialRecordDetailSchema,
        await browserApi.GET("/api/v1/official-records/applications/{id}", {
          params: { path: { id: uuid(id) }, header: unit },
        }),
      ),
    resume: async (id, mode) =>
      parseData(
        C.OfficialRecordDetailSchema,
        await browserApi.POST("/api/v1/official-records/applications/{id}/resume", {
          params: { path: { id: uuid(id) }, header: creation() },
          body: parseInput(C.OfficialRecordResumeRequestSchema, { mode }),
        }),
      ),
    resumeBatch: async (input) =>
      parseData(
        C.OfficialRecordResumeBatchResponseSchema,
        await browserApi.POST("/api/v1/official-records/resume", {
          params: { header: creation() },
          body: parseInput(C.OfficialRecordResumeBatchRequestSchema, input),
        }),
      ),
    decide: async (id, input) =>
      parseData(
        C.OfficialRecordDetailSchema,
        await browserApi.POST("/api/v1/official-records/applications/{id}/decision", {
          params: { path: { id: uuid(id) }, header: creation() },
          body: parseInput(C.OfficialRecordDecisionRequestSchema, input),
        }),
      ),
    markExternal: async (input) =>
      parseData(
        C.OfficialRecordExternalBatchResponseSchema,
        await browserApi.POST("/api/v1/official-records/external", {
          params: { header: creation() },
          body: parseInput(C.OfficialRecordExternalBatchRequestSchema, input),
        }),
      ),
    settings: async () =>
      parseData(
        C.OfficialRecordSettingsSchema,
        await browserApi.GET("/api/v1/official-records/settings", { params: { header: unit } }),
      ),
    saveSettings: async (unitId, input) =>
      parseData(
        C.OfficialRecordUnitSettingsSchema,
        await browserApi.PUT("/api/v1/official-records/settings/{unitId}", {
          params: { path: { unitId: uuid(unitId) }, header: creation() },
          body: parseInput(C.OfficialRecordSettingsUpdateSchema, input),
        }),
      ),
    testConnection: async (unitId) =>
      parseData(
        C.OfficialRecordConnectionTestSchema,
        await browserApi.POST("/api/v1/official-records/settings/{unitId}/test", {
          params: { path: { unitId: uuid(unitId) }, header: creation() },
        }),
      ),
  };
}
