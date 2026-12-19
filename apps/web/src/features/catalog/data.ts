// Referência: M03/M04 3.5.
//
// Fachada de dados do catálogo de vacinas da rede (M04 2.4.2, rotas da seção 4.1): vacinas e
// apresentações comerciais. Ler: `stock.read`; gerir: `stock.catalog.manage` de rede (MFA).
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
  };
}
