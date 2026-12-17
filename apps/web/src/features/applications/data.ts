// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M08, ADR-0013). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados do Registro de aplicações para as telas, pela API real com o cliente do
// navegador (cookies first-party, cabeçalho anti-CSRF, erros como `ProblemError`). Os testes de
// componente substituem este módulo pelo mock `@/mocks/applications/data` (a criar na T-0021).
//
// - `X-Unit-Id` = unidade ativa da sessão; a aplicação e as opções levam também `unitId` (a API
//   confere a permissão nessa unidade).
// - `Idempotency-Key` nova a cada envio na aplicação e no estorno.
//
// LGPD (dado de saúde): respostas da triagem, motivos, o histórico e o cartão ficam só no estado do
// componente; nada em URL, console ou storage. O histórico e o cartão são leituras auditadas.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { idempotencyKey } from "@/lib/api/idempotency";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData, parseInput } from "@/lib/api/response";

/** Operações do Registro de aplicações. Erros chegam como `ProblemError`. */
export interface ApplicationsData {
  /** `GET /applications/screening` (`applications.write`): perguntas em vigor, com a versão. */
  screening(): Promise<C.ScreeningQuestionnaire>;
  /** `GET /applications/options` (`applications.write`): lotes FEFO, triagem e doses anteriores. */
  options(query: C.ApplicationOptionsQuery): Promise<C.ApplicationOptions>;
  /** `POST /applications` (`applications.write`): aplica e consome a dose do lote numa transação. */
  apply(input: C.ApplicationCreateRequest): Promise<C.VaccineApplication>;
  /**
   * `POST /applications/:id/reversal` (`applications.reverse`): por outra pessoa, com motivo. (0.19.1) Com
   * `lossReason`, o produto foi descartado: a pessoa recupera a dose e o lote registra a perda.
   */
  reverse(id: string, input: C.ApplicationReversalRequest): Promise<C.VaccineApplication>;
  /**
   * (0.19.1) `GET /applications/by-lot?lotId=` (`applications.read`; LEITURA AUDITADA): as pessoas vacinadas com o lote,
   * nas unidades de quem lê, com as estornadas e a origem.
   */
  byLot(lotId: string): Promise<C.ApplicationLotPatientList>;
  /**
   * (0.19.3) `POST /applications/:id/official-record/retry` (`applications.write` na unidade da aplicação): o envio à
   * RNDS com erro volta para a fila, na mesma linha (`application.official_record_not_retryable` fora do erro).
   */
  retryOfficialRecord(id: string): Promise<C.VaccineApplication>;
  completeRiaContext(id: string, input: C.RiaContextCompletion): Promise<C.VaccineApplication>;
  /**
   * (0.26.1) `GET /official-records` (`applications.read` na unidade ativa; LEITURA AUDITADA): os envios à RNDS da
   * unidade, da aplicação mais recente à mais antiga, com a pessoa, a vacina, o vacinador, o erro e o atraso.
   */
  officialRecords(query?: Omit<C.OfficialRecordListQuery, "unitId">): Promise<C.OfficialRecordPage>;
  /** (0.26.1) `GET /official-records/summary`: contagens por situação e os que passaram das 24 horas. */
  officialRecordSummary(): Promise<C.OfficialRecordSummary>;
  /** (0.26.1) `POST /official-records/retry` (`applications.write`): devolve à fila os com erro (até 100). */
  retryOfficialRecords(outboxIds: string[]): Promise<C.OfficialRecordRetryResponse>;
  /** `GET /patients/:id/applications` (`applications.read`): histórico da pessoa (leitura auditada). */
  history(patientId: string): Promise<C.VaccineApplicationList>;
  /**
   * `GET /patients/:id/vaccination-record` (`applications.read`, leitura auditada, ADR-0014): o cartão inteiro
   * numa leitura (aplicações da rede, doses de outro local e a situação vacinal).
   */
  record(patientId: string): Promise<C.VaccinationRecord>;
  /** `POST /patients/:id/external-doses` (`applications.write`): dose tomada fora da rede, sem estoque. */
  recordExternalDose(patientId: string, input: C.ExternalDoseCreateRequest): Promise<C.ExternalDose>;
  /** `POST /external-doses/:id/void` (`applications.write`): anula a dose de outro local, com motivo. */
  voidExternalDose(id: string, input: C.ExternalDoseVoidRequest): Promise<C.ExternalDose>;
  /** `GET /users/:id/professional-registry` (`admin.users.manage`). */
  professionalRegistry(userId: string): Promise<C.ProfessionalRegistryView>;
  /** `PUT /users/:id/professional-registry` (`admin.users.manage`); `registry: null` remove. */
  setProfessionalRegistry(
    userId: string,
    input: C.ProfessionalRegistryUpdateRequest,
  ): Promise<C.ProfessionalRegistryView>;
}

function uuid(id: string): string {
  if (!C.UuidSchema.safeParse(id).success) throw new ProblemError(problemFromCode("resource.not_found"));
  return id;
}

export function createApplicationsData(session: C.SessionContext): ApplicationsData {
  const unit = { "x-unit-id": session.activeUnitId };
  const creation = () => ({ ...unit, "Idempotency-Key": idempotencyKey() });

  return {
    screening: async () =>
      parseData(
        C.ScreeningQuestionnaireSchema,
        await browserApi.GET("/api/v1/applications/screening", { params: { header: unit } }),
      ),
    options: async (query) =>
      parseData(
        C.ApplicationOptionsSchema,
        await browserApi.GET("/api/v1/applications/options", {
          params: { header: unit, query: parseInput(C.ApplicationOptionsQuerySchema, query) },
        }),
      ),
    apply: async (input) =>
      parseData(
        C.VaccineApplicationSchema,
        await browserApi.POST("/api/v1/applications", {
          params: { header: creation() },
          body: parseInput(C.ApplicationCreateRequestSchema, input),
        }),
      ),
    reverse: async (id, input) =>
      parseData(
        C.VaccineApplicationSchema,
        await browserApi.POST("/api/v1/applications/{id}/reversal", {
          params: { path: { id: uuid(id) }, header: creation() },
          body: parseInput(C.ApplicationReversalRequestSchema, input),
        }),
      ),
    byLot: async (lotId) =>
      parseData(
        C.ApplicationLotPatientListSchema,
        await browserApi.GET("/api/v1/applications/by-lot", {
          params: { header: unit, query: parseInput(C.ApplicationLotQuerySchema, { lotId }) },
        }),
      ),
    completeRiaContext: async (id, input) =>
      parseData(
        C.VaccineApplicationSchema,
        await browserApi.POST("/api/v1/applications/{id}/official-record/context", {
          params: { path: { id: uuid(id) }, header: creation() },
          body: parseInput(C.RiaContextCompletionSchema, input),
        }),
      ),
    retryOfficialRecord: async (id) =>
      parseData(
        C.VaccineApplicationSchema,
        await browserApi.POST("/api/v1/applications/{id}/official-record/retry", {
          params: { path: { id: uuid(id) }, header: creation() },
        }),
      ),
    officialRecords: async (query = {}) =>
      parseData(
        C.OfficialRecordPageSchema,
        await browserApi.GET("/api/v1/official-records", {
          params: {
            header: unit,
            query: parseInput(C.OfficialRecordListQuerySchema, { ...query, unitId: session.activeUnitId }),
          },
        }),
      ),
    officialRecordSummary: async () =>
      parseData(
        C.OfficialRecordSummarySchema,
        await browserApi.GET("/api/v1/official-records/summary", {
          params: { header: unit, query: { unitId: session.activeUnitId } },
        }),
      ),
    retryOfficialRecords: async (outboxIds) =>
      parseData(
        C.OfficialRecordRetryResponseSchema,
        await browserApi.POST("/api/v1/official-records/retry", {
          params: { header: creation() },
          body: parseInput(C.OfficialRecordRetryRequestSchema, { unitId: session.activeUnitId, outboxIds }),
        }),
      ),
    history: async (patientId) =>
      parseData(
        C.VaccineApplicationListSchema,
        await browserApi.GET("/api/v1/patients/{id}/applications", {
          params: { path: { id: uuid(patientId) }, header: unit },
        }),
      ),
    record: async (patientId) =>
      parseData(
        C.VaccinationRecordSchema,
        await browserApi.GET("/api/v1/patients/{id}/vaccination-record", {
          params: { path: { id: uuid(patientId) }, header: unit },
        }),
      ),
    recordExternalDose: async (patientId, input) =>
      parseData(
        C.ExternalDoseSchema,
        await browserApi.POST("/api/v1/patients/{id}/external-doses", {
          params: { path: { id: uuid(patientId) }, header: creation() },
          body: parseInput(C.ExternalDoseCreateRequestSchema, input),
        }),
      ),
    voidExternalDose: async (id, input) =>
      parseData(
        C.ExternalDoseSchema,
        await browserApi.POST("/api/v1/external-doses/{id}/void", {
          params: { path: { id: uuid(id) }, header: creation() },
          body: parseInput(C.ExternalDoseVoidRequestSchema, input),
        }),
      ),
    professionalRegistry: async (userId) =>
      parseData(
        C.ProfessionalRegistryViewSchema,
        await browserApi.GET("/api/v1/users/{id}/professional-registry", {
          params: { path: { id: uuid(userId) }, header: unit },
        }),
      ),
    setProfessionalRegistry: async (userId, input) =>
      parseData(
        C.ProfessionalRegistryViewSchema,
        await browserApi.PUT("/api/v1/users/{id}/professional-registry", {
          params: { path: { id: uuid(userId) }, header: unit },
          body: parseInput(C.ProfessionalRegistryUpdateRequestSchema, input),
        }),
      ),
  };
}
