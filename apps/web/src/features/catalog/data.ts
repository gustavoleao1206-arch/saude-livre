// Referência: M03/M04 3.5.
//
// Fachada de dados do catálogo da rede (M04 2.4.2, rotas da seção 4.1): vacinas, apresentações
// comerciais e insumos (ADR-0054 §11). Ler: `stock.read`; gerir: `stock.catalog.manage` de rede (MFA).
//
// - Toda alteração envia a `version` lida (`resource.version_conflict` se outra pessoa mudou).
// - Depois do primeiro uso (`locked`), fatores, faixa e validade depois de aberto não mudam
//   (`catalog.locked_after_use`).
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

export interface CatalogData {
  // --- Vacinas ---
  /** `GET /vaccines` (cursor; busca por nome ou sigla). */
  listVaccines(query: C.VaccineListQuery): Promise<C.VaccinePage>;
  /** `GET /vaccines/:id`. */
  getVaccine(id: string): Promise<C.Vaccine>;
  /** `POST /vaccines` → 201 (`Idempotency-Key` obrigatório; `catalog.name_duplicate`). */
  createVaccine(input: C.VaccineCreateRequest): Promise<C.Vaccine>;
  /** `PATCH /vaccines/:id` com `version`. */
  updateVaccine(id: string, input: C.VaccineUpdateRequest): Promise<C.Vaccine>;
  /** `POST /vaccines/:id/deactivate` com `version`. */
  deactivateVaccine(id: string, input: C.VersionedRequest): Promise<C.Vaccine>;
  /** `POST /vaccines/:id/reactivate` com `version`. */
  reactivateVaccine(id: string, input: C.VersionedRequest): Promise<C.Vaccine>;

  // --- Apresentações ---
  /** `GET /vaccine-products` (cursor; vacina, situação e busca por nome comercial, fabricante, GTIN ou ANVISA). */
  listProducts(query: C.VaccineProductListQuery): Promise<C.VaccineProductPage>;
  /** `GET /vaccine-products/:id`. */
  getProduct(id: string): Promise<C.VaccineProduct>;
  /** (0.69.0, ADR-0054) `GET /vaccine-products/:id/note-hint` (`stock.catalog.manage`): NCM, CEST e classificação da última nota em XML. */
  productNoteHint(id: string): Promise<C.ItemNoteHint>;
  /** `POST /vaccine-products` → 201 (`catalog.gtin_duplicate`, `catalog.product_inactive`). */
  createProduct(input: C.VaccineProductCreateRequest): Promise<C.VaccineProduct>;
  /** `PATCH /vaccine-products/:id` com `version` (`catalog.locked_after_use`). */
  updateProduct(id: string, input: C.VaccineProductUpdateRequest): Promise<C.VaccineProduct>;
  /** `POST /vaccine-products/:id/deactivate` com `version`. */
  deactivateProduct(id: string, input: C.VersionedRequest): Promise<C.VaccineProduct>;
  /** `POST /vaccine-products/:id/reactivate` com `version` (vacina desativada → `catalog.product_inactive`). */
  reactivateProduct(id: string, input: C.VersionedRequest): Promise<C.VaccineProduct>;

  // --- Insumos (0.70.0, ADR-0054 §11) ---
  /** `GET /consumables` (cursor; categoria, situação e busca por nome ou GTIN). */
  listConsumables(query: C.ConsumableListQuery): Promise<C.ConsumablePage>;
  /** `GET /consumables/:id`. */
  getConsumable(id: string): Promise<C.Consumable>;
  /** `GET /consumables/:id/note-hint` (`stock.catalog.manage`): NCM, CEST e classificação da última nota em XML. */
  consumableNoteHint(id: string): Promise<C.ItemNoteHint>;
  /** `POST /consumables` → 201 (`consumable.name_duplicate`, `consumable.gtin_duplicate`). */
  createConsumable(input: C.ConsumableCreateRequest): Promise<C.Consumable>;
  /** `PATCH /consumables/:id` com `version` (`consumable.unit_locked` depois do primeiro movimento). */
  updateConsumable(id: string, input: C.ConsumableUpdateRequest): Promise<C.Consumable>;
  /** `POST /consumables/:id/deactivate` com `version`: o saldo continua e pode ser gasto. */
  deactivateConsumable(id: string, input: C.VersionedRequest): Promise<C.Consumable>;
  /** `POST /consumables/:id/reactivate` com `version`. */
  reactivateConsumable(id: string, input: C.VersionedRequest): Promise<C.Consumable>;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createCatalogData(session: C.SessionContext): CatalogData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ path: { id: pathId(id) }, header });
  return {
    listVaccines: async (query) =>
      parseData(
        C.VaccinePageSchema,
        await browserApi.GET("/api/v1/vaccines", {
          params: { query: queryOf(C.VaccineListQuerySchema, query), header },
        }),
      ),
    getVaccine: async (id) =>
      parseData(C.VaccineSchema, await browserApi.GET("/api/v1/vaccines/{id}", { params: byId(id) })),
    createVaccine: async (input) =>
      parseData(
        C.VaccineSchema,
        await browserApi.POST("/api/v1/vaccines", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.VaccineCreateRequestSchema, input),
        }),
      ),
    updateVaccine: async (id, input) =>
      parseData(
        C.VaccineSchema,
        await browserApi.PATCH("/api/v1/vaccines/{id}", {
          params: byId(id),
          body: parseInput(C.VaccineUpdateRequestSchema, input),
        }),
      ),
    deactivateVaccine: async (id, input) =>
      parseData(
        C.VaccineSchema,
        await browserApi.POST("/api/v1/vaccines/{id}/deactivate", {
          params: byId(id),
          body: parseInput(C.VersionedRequestSchema, input),
        }),
      ),
    reactivateVaccine: async (id, input) =>
      parseData(
        C.VaccineSchema,
        await browserApi.POST("/api/v1/vaccines/{id}/reactivate", {
          params: byId(id),
          body: parseInput(C.VersionedRequestSchema, input),
        }),
      ),

    listProducts: async (query) =>
      parseData(
        C.VaccineProductPageSchema,
        await browserApi.GET("/api/v1/vaccine-products", {
          params: { query: queryOf(C.VaccineProductListQuerySchema, query), header },
        }),
      ),
    getProduct: async (id) =>
      parseData(C.VaccineProductSchema, await browserApi.GET("/api/v1/vaccine-products/{id}", { params: byId(id) })),
    productNoteHint: async (id) =>
      parseData(
        C.ItemNoteHintSchema,
        await browserApi.GET("/api/v1/vaccine-products/{id}/note-hint", { params: byId(id) }),
      ),
    createProduct: async (input) =>
      parseData(
        C.VaccineProductSchema,
        await browserApi.POST("/api/v1/vaccine-products", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.VaccineProductCreateRequestSchema, input),
        }),
      ),
    updateProduct: async (id, input) =>
      parseData(
        C.VaccineProductSchema,
        await browserApi.PATCH("/api/v1/vaccine-products/{id}", {
          params: byId(id),
          body: parseInput(C.VaccineProductUpdateRequestSchema, input),
        }),
      ),
    deactivateProduct: async (id, input) =>
      parseData(
        C.VaccineProductSchema,
        await browserApi.POST("/api/v1/vaccine-products/{id}/deactivate", {
          params: byId(id),
          body: parseInput(C.VersionedRequestSchema, input),
        }),
      ),
    reactivateProduct: async (id, input) =>
      parseData(
        C.VaccineProductSchema,
        await browserApi.POST("/api/v1/vaccine-products/{id}/reactivate", {
          params: byId(id),
          body: parseInput(C.VersionedRequestSchema, input),
        }),
      ),

    listConsumables: async (query) =>
      parseData(
        C.ConsumablePageSchema,
        await browserApi.GET("/api/v1/consumables", {
          params: { query: queryOf(C.ConsumableListQuerySchema, query), header },
        }),
      ),
    getConsumable: async (id) =>
      parseData(C.ConsumableSchema, await browserApi.GET("/api/v1/consumables/{id}", { params: byId(id) })),
    consumableNoteHint: async (id) =>
      parseData(C.ItemNoteHintSchema, await browserApi.GET("/api/v1/consumables/{id}/note-hint", { params: byId(id) })),
    createConsumable: async (input) =>
      parseData(
        C.ConsumableSchema,
        await browserApi.POST("/api/v1/consumables", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.ConsumableCreateRequestSchema, input),
        }),
      ),
    updateConsumable: async (id, input) =>
      parseData(
        C.ConsumableSchema,
        await browserApi.PATCH("/api/v1/consumables/{id}", {
          params: byId(id),
          body: parseInput(C.ConsumableUpdateRequestSchema, input),
        }),
      ),
    deactivateConsumable: async (id, input) =>
      parseData(
        C.ConsumableSchema,
        await browserApi.POST("/api/v1/consumables/{id}/deactivate", {
          params: byId(id),
          body: parseInput(C.VersionedRequestSchema, input),
        }),
      ),
    reactivateConsumable: async (id, input) =>
      parseData(
        C.ConsumableSchema,
        await browserApi.POST("/api/v1/consumables/{id}/reactivate", {
          params: byId(id),
          body: parseInput(C.VersionedRequestSchema, input),
        }),
      ),
  };
}
