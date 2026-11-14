// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M03/M04 3.5). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados da CADEIA DE FRIO (M04 2.4.13, decisão 3): equipamentos de refrigeração da
// unidade e leituras de temperatura. Ler: `stock.read`; equipamentos: `stock.settings.manage`;
// leituras e correções: `stock.temperature.record`.
//
// - A faixa do equipamento trava na primeira leitura (`stock.equipment_locked`).
// - A leitura copia a faixa do equipamento e calcula `outOfRange` (na API, o banco calcula).
// - Correção = leitura nova que aponta a errada, com motivo; a errada continua no histórico.
// - `measuredAt` nas últimas 24 h e nunca no futuro (`stock.reading_out_of_window`).
//
// Integração (C-11): pela API real, com o cliente do navegador (cookies first-party, anti-CSRF,
// erros como `ProblemError`), `X-Unit-Id` da unidade ativa e `Idempotency-Key` nova em cada
// criação. Corpos e filtros passam pelo esquema do contrato antes da rede; ids fora do formato
// UUID viram `resource.not_found` sem chamar a API. Nos testes de componente, `src/test/setup.ts`
// troca esta fachada pela API fictícia em memória `@/mocks/supplies/*`; nos E2E com mocks, a mesma
// API fictícia responde por HTTP (`e2e/support/fake-supplies-api.ts`).
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface ColdChainData {
  /** `GET /cold-equipments?unitId=`. */
  equipments(query: C.ColdEquipmentListQuery): Promise<C.ColdEquipmentList>;
  /** `POST /cold-equipments` → 201. */
  createEquipment(input: C.ColdEquipmentCreateRequest): Promise<C.ColdEquipment>;
  /** `PATCH /cold-equipments/:id` com `version`. */
  updateEquipment(id: string, input: C.ColdEquipmentUpdateRequest): Promise<C.ColdEquipment>;
  /** `POST /cold-equipments/:id/deactivate` com `version`. */
  deactivateEquipment(id: string, input: C.VersionedRequest): Promise<C.ColdEquipment>;
  /** `POST /cold-equipments/:id/reactivate` com `version`. */
  reactivateEquipment(id: string, input: C.VersionedRequest): Promise<C.ColdEquipment>;
  /** `GET /cold-equipments/:id/readings` (cursor; período, fora da faixa). */
  readings(equipmentId: string, query: C.TemperatureReadingListQuery): Promise<C.TemperatureReadingPage>;
  /** `POST /cold-equipments/:id/readings` → 201. */
  recordReading(equipmentId: string, input: C.TemperatureReadingCreateRequest): Promise<C.TemperatureReading>;
  /** `POST /cold-equipments/:id/readings/:readingId/correction` → 201. */
  correctReading(
    equipmentId: string,
    readingId: string,
    input: C.TemperatureReadingCorrectionRequest,
  ): Promise<C.TemperatureReading>;
  /**
   * `POST /cold-equipments/:id/readings/:readingId/confirm` (`stock.quality.release`, decisão 18):
   * confirma a correção de uma leitura fora da faixa. Quem registrou a correção não confirma
   * (`stock.self_approval`). Enquanto não for confirmada, o alerta de temperatura continua.
   */
  confirmCorrection(equipmentId: string, readingId: string): Promise<C.TemperatureReading>;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createColdChainData(session: C.SessionContext): ColdChainData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ path: { id: pathId(id) }, header });
  return {
    equipments: async (query) =>
      parseData(
        C.ColdEquipmentListSchema,
        await browserApi.GET("/api/v1/cold-equipments", {
          params: { query: queryOf(C.ColdEquipmentListQuerySchema, query), header },
        }),
      ),
    createEquipment: async (input) =>
      parseData(
        C.ColdEquipmentSchema,
        await browserApi.POST("/api/v1/cold-equipments", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.ColdEquipmentCreateRequestSchema, input),
        }),
      ),
    updateEquipment: async (id, input) =>
      parseData(
        C.ColdEquipmentSchema,
        await browserApi.PATCH("/api/v1/cold-equipments/{id}", {
          params: byId(id),
          body: parseInput(C.ColdEquipmentUpdateRequestSchema, input),
        }),
      ),
    deactivateEquipment: async (id, input) =>
      parseData(
        C.ColdEquipmentSchema,
        await browserApi.POST("/api/v1/cold-equipments/{id}/deactivate", {
          params: byId(id),
          body: parseInput(C.VersionedRequestSchema, input),
        }),
      ),
    reactivateEquipment: async (id, input) =>
      parseData(
        C.ColdEquipmentSchema,
        await browserApi.POST("/api/v1/cold-equipments/{id}/reactivate", {
          params: byId(id),
          body: parseInput(C.VersionedRequestSchema, input),
        }),
      ),
    readings: async (equipmentId, query) =>
      parseData(
        C.TemperatureReadingPageSchema,
        await browserApi.GET("/api/v1/cold-equipments/{id}/readings", {
          params: {
            path: { id: pathId(equipmentId) },
            query: queryOf(C.TemperatureReadingListQuerySchema, query),
            header,
          },
        }),
      ),
    recordReading: async (equipmentId, input) =>
      parseData(
        C.TemperatureReadingSchema,
        await browserApi.POST("/api/v1/cold-equipments/{id}/readings", {
          params: { path: { id: pathId(equipmentId) }, header: creationHeaders(session) },
          body: parseInput(C.TemperatureReadingCreateRequestSchema, input),
        }),
      ),
    correctReading: async (equipmentId, readingId, input) =>
      parseData(
        C.TemperatureReadingSchema,
        await browserApi.POST("/api/v1/cold-equipments/{id}/readings/{readingId}/correction", {
          params: {
            path: { id: pathId(equipmentId), readingId: pathId(readingId) },
            header: creationHeaders(session),
          },
          body: parseInput(C.TemperatureReadingCorrectionRequestSchema, input),
        }),
      ),
    confirmCorrection: async (equipmentId, readingId) =>
      parseData(
        C.TemperatureReadingSchema,
        await browserApi.POST("/api/v1/cold-equipments/{id}/readings/{readingId}/confirm", {
          params: { path: { id: pathId(equipmentId), readingId: pathId(readingId) }, header },
        }),
      ),
  };
}
