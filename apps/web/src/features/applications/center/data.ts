// Referência: ADR-0068 (contratos 0.90.0) e ADR-0074 (0.97.0: sala por atendimento e Visão geral da gestão).
//
// Fachada da Central de Vacinação, pela API real com o cliente do navegador (cookies first-party, cabeçalho anti-CSRF,
// erros como `ProblemError`). Os testes de componente substituem este módulo por `@/mocks/vaccination-center/data`.
//
// - A busca por nome, código, CPF ou número da venda vai sempre no corpo do pedido, nunca no endereço.
// - `X-Unit-Id` é a unidade ativa. As consultas levam `unitId` (nulo: todas as unidades em que a pessoa pode ver a Central).
// - As gravações recebem a chave de repetição de quem chama: reenviar o mesmo pedido, depois de uma falha de rede, devolve
//   o resultado que já existe em vez de gravar de novo (ver `useAttempt`).
//
// LGPD (dado de saúde): fila, conferência, registros, relatos e carteira ficam só no estado do componente.
import * as C from "@sl/contracts";
import { createAppointmentsData } from "@/features/appointments/data";
import { browserApi } from "@/lib/api/browser";
import { pathId } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface VaccinationCenterData {
  /** `POST /vaccination-center/summary`: os indicadores e os totais por unidade. */
  summary(input: C.VaccinationSummaryRequest): Promise<C.VaccinationSummary>;
  /** `POST /vaccination-center/doses/query`: a fila de doses contratadas ainda não aplicadas. */
  queue(input: C.VaccinationQueueRequest): Promise<C.VaccinationQueuePage>;
  /** `GET /vaccination-center/doses/:id` (`applications.write`; leitura auditada): tudo para conferir uma dose. */
  dose(entitlementId: string, unitId: string): Promise<C.VaccinationDoseContext>;
  /** `GET /applications/options` (`applications.write`): lotes pelo FEFO, triagem e doses anteriores. */
  options(entitlementId: string, unitId: string): Promise<C.ApplicationOptions>;
  /** `POST /applications`: a única chamada que registra a aplicação e baixa a dose. */
  apply(input: C.ApplicationCreateRequest, key: string): Promise<C.VaccineApplication>;
  /** `POST /vaccination-center/applications/query`: doses aplicadas, por lote, unidade, pessoa e período. */
  history(input: C.VaccinationHistoryRequest): Promise<C.VaccinationHistoryPage>;
  /** `GET /vaccination-center/applications/:id` (leitura auditada). */
  record(id: string): Promise<C.VaccinationRecordDetail>;
  /** `POST /vaccination-center/applications/:id/document`: comprovante ou etiqueta. Não mexe em estoque. */
  document(id: string, input: C.VaccinationDocumentRequest): Promise<C.VaccinationDocument>;
  /** `GET /applications/:id/rectification` (`applications.reverse`). */
  rectificationOptions(id: string): Promise<C.RectificationOptions>;
  /** `POST /applications/:id/rectification` (`applications.reverse`, por outra pessoa). */
  rectify(id: string, input: C.ApplicationRectificationRequest, key: string): Promise<C.VaccinationRecordDetail>;
  /** `POST /applications/:id/reversal` (`applications.reverse`, por outra pessoa). */
  reverse(id: string, input: C.ApplicationReversalRequest, key: string): Promise<C.VaccineApplication>;
  /** `POST /vaccination-center/returns/query`: retornos atrasados, próximos, para revisão e com horário. */
  returns(input: C.VaccinationReturnsRequest): Promise<C.VaccinationReturnsPage>;
  /** `POST /vaccination-center/forecasts/suggestion`: datas calculadas, com o fundamento. */
  suggestForecast(input: C.VaccinationForecastSuggestionRequest): Promise<C.VaccinationForecastSuggestion>;
  /** `POST /vaccination-center/forecasts`: grava a previsão. Não marca horário. */
  saveForecast(input: C.VaccinationForecastCreateRequest, key: string): Promise<C.VaccinationForecast>;
  /** `POST /vaccination-center/forecasts/:id/cancellation`. */
  cancelForecast(id: string, input: C.VaccinationForecastCancelRequest, key: string): Promise<C.VaccinationForecast>;
  /** `GET /vaccination-center/schedule-rules`: a versão das regras do calendário e a aprovação. */
  scheduleRules(): Promise<C.ScheduleRules>;
  /** `POST /vaccination-center/schedule-rules/decision` (responsável técnico). */
  decideScheduleRules(input: C.ScheduleRulesDecisionRequest): Promise<C.ScheduleRules>;
  /** `POST /vaccination-center/reactions/query`, sem o relato. */
  reactions(input: C.ReactionQueryRequest): Promise<C.ReactionPage>;
  /** `GET /vaccination-center/reactions/:id` (leitura auditada). */
  reaction(id: string): Promise<C.ReactionDetail>;
  /** `POST /vaccination-center/reactions`. */
  createReaction(input: C.ReactionCreateRequest, key: string): Promise<C.ReactionDetail>;
  /** `POST /vaccination-center/reactions/:id/entries`: acompanhamento, correção, encerramento ou reabertura. */
  addReactionEntry(id: string, input: C.ReactionEntryRequest, key: string): Promise<C.ReactionDetail>;
  /** `POST /vaccination-center/people/query`: acha a pessoa para abrir a carteira. */
  people(input: C.VaccinationPeopleRequest): Promise<C.VaccinationPeople>;
  /** `GET /vaccination-center/people/:id` (leitura auditada): contratadas, previsões e linha do tempo. */
  person(id: string): Promise<C.VaccinationPersonView>;
  /** `GET /patients/:id/vaccination-record` (leitura auditada): aplicadas na rede, de outro local e situação vacinal. */
  card(id: string): Promise<C.VaccinationRecord>;

  // ---------------------------------------------------------------- a sala por atendimento (0.97.0, ADR-0074)

  /** `POST /vaccination-center/room/query`: uma linha por atendimento, com os totais de cada etapa. */
  room(input: C.VaccinationRoomRequest): Promise<C.VaccinationRoomPage>;
  /** `GET /vaccination-center/attendances/:id` (leitura auditada): o atendimento por inteiro. */
  attendance(id: string): Promise<C.VaccinationAttendanceDetail>;
  /** `POST /vaccination-center/attendances/:id/transfer`: outra pessoa assume, com motivo e auditoria. */
  transfer(id: string, input: C.AttendanceTransferRequest, key: string): Promise<C.VaccinationAttendanceDetail>;
  /** `GET /vaccination-center/doses/:id/outcome` (`applications.write`): o que houve com uma gravação sem resposta. */
  outcome(entitlementId: string, unitId: string): Promise<C.VaccinationDoseOutcome>;
  /** `GET /vaccination-center/professionals`: as pessoas do filtro. */
  professionals(): Promise<C.VaccinationProfessionals>;
  /** `POST /vaccination-center/overview`: os números da gestão, por unidade e no total. */
  overview(input: C.VaccinationOverviewRequest): Promise<C.VaccinationOverview>;
  /** `POST /vaccination-center/overview/revenue` (`dashboard.management.read`): os lançamentos do faturamento. */
  revenue(input: C.VaccinationRevenueRequest): Promise<C.VaccinationRevenuePage>;
  /**
   * O andamento do atendimento, pelas operações que já são da agenda (ADR-0044): `check-in`, `start`, `complete`, `leave` e o
   * encaixe por chegada (`fit-in`). A versão impede que duas pessoas mudem o mesmo atendimento.
   */
  checkIn(id: string, version: number): Promise<void>;
  start(id: string, version: number): Promise<void>;
  complete(id: string, version: number): Promise<void>;
  leave(id: string, version: number): Promise<void>;
  walkIn(input: { unitId: string; patientId: string; entitlementIds: string[] }): Promise<void>;
}

export function createVaccinationCenterData(session: C.SessionContext): VaccinationCenterData {
  const unit = { "x-unit-id": session.activeUnitId };
  const writing = (key: string) => ({ ...unit, "Idempotency-Key": key });
  const base = { params: { header: unit } };
  const agenda = createAppointmentsData(session);

  return {
    summary: async (input) =>
      parseData(
        C.VaccinationSummarySchema,
        await browserApi.POST("/api/v1/vaccination-center/summary", {
          ...base,
          body: parseInput(C.VaccinationSummaryRequestSchema, input),
        }),
      ),
    queue: async (input) =>
      parseData(
        C.VaccinationQueuePageSchema,
        await browserApi.POST("/api/v1/vaccination-center/doses/query", {
          ...base,
          body: parseInput(C.VaccinationQueueRequestSchema, input),
        }),
      ),
    dose: async (id, unitId) =>
      parseData(
        C.VaccinationDoseContextSchema,
        await browserApi.GET("/api/v1/vaccination-center/doses/{id}", {
          params: {
            header: unit,
            path: { id: pathId(id) },
            query: parseInput(C.VaccinationDoseContextQuerySchema, { unitId }),
          },
        }),
      ),
    options: async (entitlementId, unitId) =>
      parseData(
        C.ApplicationOptionsSchema,
        await browserApi.GET("/api/v1/applications/options", {
          params: { header: unit, query: parseInput(C.ApplicationOptionsQuerySchema, { unitId, entitlementId }) },
        }),
      ),
    apply: async (input, key) =>
      parseData(
        C.VaccineApplicationSchema,
        await browserApi.POST("/api/v1/applications", {
          params: { header: writing(key) },
          body: parseInput(C.ApplicationCreateRequestSchema, input),
        }),
      ),
    history: async (input) =>
      parseData(
        C.VaccinationHistoryPageSchema,
        await browserApi.POST("/api/v1/vaccination-center/applications/query", {
          ...base,
          body: parseInput(C.VaccinationHistoryRequestSchema, input),
        }),
      ),
    record: async (id) =>
      parseData(
        C.VaccinationRecordDetailSchema,
        await browserApi.GET("/api/v1/vaccination-center/applications/{id}", {
          params: { header: unit, path: { id: pathId(id) } },
        }),
      ),
    document: async (id, input) =>
      parseData(
        C.VaccinationDocumentSchema,
        await browserApi.POST("/api/v1/vaccination-center/applications/{id}/document", {
          params: { header: unit, path: { id: pathId(id) } },
          body: parseInput(C.VaccinationDocumentRequestSchema, input),
        }),
      ),
    rectificationOptions: async (id) =>
      parseData(
        C.RectificationOptionsSchema,
        await browserApi.GET("/api/v1/applications/{id}/rectification", {
          params: { header: unit, path: { id: pathId(id) } },
        }),
      ),
    rectify: async (id, input, key) =>
      parseData(
        C.VaccinationRecordDetailSchema,
        await browserApi.POST("/api/v1/applications/{id}/rectification", {
          params: { header: writing(key), path: { id: pathId(id) } },
          body: parseInput(C.ApplicationRectificationRequestSchema, input),
        }),
      ),
    reverse: async (id, input, key) =>
      parseData(
        C.VaccineApplicationSchema,
        await browserApi.POST("/api/v1/applications/{id}/reversal", {
          params: { header: writing(key), path: { id: pathId(id) } },
          body: parseInput(C.ApplicationReversalRequestSchema, input),
        }),
      ),
    returns: async (input) =>
      parseData(
        C.VaccinationReturnsPageSchema,
        await browserApi.POST("/api/v1/vaccination-center/returns/query", {
          ...base,
          body: parseInput(C.VaccinationReturnsRequestSchema, input),
        }),
      ),
    suggestForecast: async (input) =>
      parseData(
        C.VaccinationForecastSuggestionSchema,
        await browserApi.POST("/api/v1/vaccination-center/forecasts/suggestion", {
          ...base,
          body: parseInput(C.VaccinationForecastSuggestionRequestSchema, input),
        }),
      ),
    saveForecast: async (input, key) =>
      parseData(
        C.VaccinationForecastSchema,
        await browserApi.POST("/api/v1/vaccination-center/forecasts", {
          params: { header: writing(key) },
          body: parseInput(C.VaccinationForecastCreateRequestSchema, input),
        }),
      ),
    cancelForecast: async (id, input, key) =>
      parseData(
        C.VaccinationForecastSchema,
        await browserApi.POST("/api/v1/vaccination-center/forecasts/{id}/cancellation", {
          params: { header: writing(key), path: { id: pathId(id) } },
          body: parseInput(C.VaccinationForecastCancelRequestSchema, input),
        }),
      ),
    scheduleRules: async () =>
      parseData(C.ScheduleRulesSchema, await browserApi.GET("/api/v1/vaccination-center/schedule-rules", base)),
    decideScheduleRules: async (input) =>
      parseData(
        C.ScheduleRulesSchema,
        await browserApi.POST("/api/v1/vaccination-center/schedule-rules/decision", {
          ...base,
          body: parseInput(C.ScheduleRulesDecisionRequestSchema, input),
        }),
      ),
    reactions: async (input) =>
      parseData(
        C.ReactionPageSchema,
        await browserApi.POST("/api/v1/vaccination-center/reactions/query", {
          ...base,
          body: parseInput(C.ReactionQueryRequestSchema, input),
        }),
      ),
    reaction: async (id) =>
      parseData(
        C.ReactionDetailSchema,
        await browserApi.GET("/api/v1/vaccination-center/reactions/{id}", {
          params: { header: unit, path: { id: pathId(id) } },
        }),
      ),
    createReaction: async (input, key) =>
      parseData(
        C.ReactionDetailSchema,
        await browserApi.POST("/api/v1/vaccination-center/reactions", {
          params: { header: writing(key) },
          body: parseInput(C.ReactionCreateRequestSchema, input),
        }),
      ),
    addReactionEntry: async (id, input, key) =>
      parseData(
        C.ReactionDetailSchema,
        await browserApi.POST("/api/v1/vaccination-center/reactions/{id}/entries", {
          params: { header: writing(key), path: { id: pathId(id) } },
          body: parseInput(C.ReactionEntryRequestSchema, input),
        }),
      ),
    people: async (input) =>
      parseData(
        C.VaccinationPeopleSchema,
        await browserApi.POST("/api/v1/vaccination-center/people/query", {
          ...base,
          body: parseInput(C.VaccinationPeopleRequestSchema, input),
        }),
      ),
    person: async (id) =>
      parseData(
        C.VaccinationPersonViewSchema,
        await browserApi.GET("/api/v1/vaccination-center/people/{id}", {
          params: { header: unit, path: { id: pathId(id) } },
        }),
      ),
    card: async (id) =>
      parseData(
        C.VaccinationRecordSchema,
        await browserApi.GET("/api/v1/patients/{id}/vaccination-record", {
          params: { header: unit, path: { id: pathId(id) } },
        }),
      ),
    room: async (input) =>
      parseData(
        C.VaccinationRoomPageSchema,
        await browserApi.POST("/api/v1/vaccination-center/room/query", {
          ...base,
          body: parseInput(C.VaccinationRoomRequestSchema, input),
        }),
      ),
    attendance: async (id) =>
      parseData(
        C.VaccinationAttendanceDetailSchema,
        await browserApi.GET("/api/v1/vaccination-center/attendances/{id}", {
          params: { header: unit, path: { id: pathId(id) } },
        }),
      ),
    transfer: async (id, input, key) =>
      parseData(
        C.VaccinationAttendanceDetailSchema,
        await browserApi.POST("/api/v1/vaccination-center/attendances/{id}/transfer", {
          params: { header: writing(key), path: { id: pathId(id) } },
          body: parseInput(C.AttendanceTransferRequestSchema, input),
        }),
      ),
    outcome: async (id, unitId) =>
      parseData(
        C.VaccinationDoseOutcomeSchema,
        await browserApi.GET("/api/v1/vaccination-center/doses/{id}/outcome", {
          params: {
            header: unit,
            path: { id: pathId(id) },
            query: parseInput(C.VaccinationDoseContextQuerySchema, { unitId }),
          },
        }),
      ),
    professionals: async () =>
      parseData(
        C.VaccinationProfessionalsSchema,
        await browserApi.GET("/api/v1/vaccination-center/professionals", base),
      ),
    overview: async (input) =>
      parseData(
        C.VaccinationOverviewSchema,
        await browserApi.POST("/api/v1/vaccination-center/overview", {
          ...base,
          body: parseInput(C.VaccinationOverviewRequestSchema, input),
        }),
      ),
    revenue: async (input) =>
      parseData(
        C.VaccinationRevenuePageSchema,
        await browserApi.POST("/api/v1/vaccination-center/overview/revenue", {
          ...base,
          body: parseInput(C.VaccinationRevenueRequestSchema, input),
        }),
      ),
    checkIn: async (id, version) => void (await agenda.checkIn(id, { version })),
    start: async (id, version) => void (await agenda.startService(id, { version })),
    complete: async (id, version) => void (await agenda.complete(id, { version })),
    leave: async (id, version) => void (await agenda.leave(id, { version })),
    walkIn: async ({ unitId, patientId, entitlementIds }) =>
      void (await agenda.fitIn({
        unitId,
        patientId,
        mode: "walk_in",
        items: entitlementIds.map((entitlementId) => ({ entitlementId })),
      })),
  };
}
