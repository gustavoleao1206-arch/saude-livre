// Fachada do catálogo de vacinas (ADR-0060, contratos 0.79.0): lista, indicadores, ficha por abas, comparação e os
// cadastros da ficha (nomes alternativos, foto, bula e informação clínica).
//
// - Criar, alterar, desativar e reativar vacina ou apresentação continuam em `../data.ts`, nas rotas de sempre.
// - A unidade da consulta vai em `unitId`; `X-Unit-Id` segue a unidade ativa da sessão.
// - Toda gravação leva a `version` lida (`resource.version_conflict` se outra pessoa mudou antes). A foto e a bula, que
//   não têm versão própria, levam em `seen` a data da que estava na tela; nula ou ausente = não havia nenhuma.
// - Nos testes de componente, `src/test/setup.ts` troca esta fachada por `@/mocks/supplies/catalog-workspace`.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface CatalogWorkspaceData {
  /** `GET /catalog/vaccines`: uma linha por vacina. */
  vaccines(query: C.CatalogListQuery): Promise<C.CatalogVaccinePage>;
  /** `GET /catalog/products`: uma linha por apresentação. */
  products(query: C.CatalogListQuery): Promise<C.CatalogProductPage>;
  /** `GET /catalog/indicators` (`stock.read`). */
  indicators(query: C.CatalogIndicatorsQuery): Promise<C.CatalogIndicators>;
  /** `GET /catalog/similar` (`stock.catalog.manage`): cadastros parecidos, antes de salvar. */
  similar(query: C.CatalogSimilarQuery): Promise<C.CatalogSimilar>;
  /** `GET /catalog/compare`: de 2 a 4 itens, sem custo. */
  compare(query: C.CatalogCompareQuery): Promise<C.CatalogCompare>;
  detail(id: string, query: C.CatalogContextQuery): Promise<C.CatalogVaccineDetail>;
  stock(id: string, query: C.CatalogContextQuery): Promise<C.CatalogStock>;
  commercial(id: string, query: C.CatalogContextQuery): Promise<C.CatalogCommercial>;
  integrations(id: string, query: C.CatalogContextQuery): Promise<C.CatalogIntegrations>;
  clinical(id: string, query: C.CatalogContextQuery): Promise<C.CatalogClinical>;
  history(id: string, query: C.CatalogHistoryQuery): Promise<C.CatalogHistoryPage>;
  /** `PUT /catalog/vaccines/:id/aliases`: troca a lista inteira. */
  updateAliases(id: string, input: C.CatalogAliasesUpdateRequest): Promise<C.Vaccine>;
  /** `PUT /catalog/products/:id/image`: o próprio arquivo no corpo (`catalog.image_invalid`). */
  uploadImage(productId: string, file: Blob, input: C.CatalogImageQuery): Promise<C.CatalogImage>;
  removeImage(productId: string, input: C.CatalogSeenQuery): Promise<void>;
  saveLeaflet(productId: string, input: C.CatalogLeafletRequest): Promise<C.CatalogLeaflet>;
  removeLeaflet(productId: string, input: C.CatalogSeenQuery): Promise<void>;
  /** `POST /catalog/vaccines/:id/clinical-sheets` → 201 (`Idempotency-Key`; `catalog.sheet_open`). */
  createSheet(vaccineId: string, input: C.CatalogClinicalCreateRequest): Promise<C.CatalogClinicalSheet>;
  updateSheet(id: string, input: C.CatalogClinicalUpdateRequest): Promise<C.CatalogClinicalSheet>;
  submitSheet(id: string, input: C.VersionedRequest): Promise<C.CatalogClinicalSheet>;
  returnSheet(id: string, input: C.CatalogClinicalReturnRequest): Promise<C.CatalogClinicalSheet>;
  publishSheet(id: string, input: C.VersionedRequest): Promise<C.CatalogClinicalSheet>;
  discardSheet(id: string, input: C.VersionedRequest): Promise<C.CatalogClinicalSheet>;
}

export function createCatalogWorkspaceData(session: C.SessionContext): CatalogWorkspaceData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ path: { id: pathId(id) }, header });
  const context = (id: string, query: C.CatalogContextQuery) => ({
    params: { ...byId(id), query: queryOf(C.CatalogContextQuerySchema, query) },
  });
  return {
    vaccines: async (query) =>
      parseData(
        C.CatalogVaccinePageSchema,
        await browserApi.GET("/api/v1/catalog/vaccines", {
          params: { query: queryOf(C.CatalogListQuerySchema, query), header },
        }),
      ),
    products: async (query) =>
      parseData(
        C.CatalogProductPageSchema,
        await browserApi.GET("/api/v1/catalog/products", {
          params: { query: queryOf(C.CatalogListQuerySchema, query), header },
        }),
      ),
    indicators: async (query) =>
      parseData(
        C.CatalogIndicatorsSchema,
        await browserApi.GET("/api/v1/catalog/indicators", {
          params: { query: queryOf(C.CatalogIndicatorsQuerySchema, query), header },
        }),
      ),
    similar: async (query) =>
      parseData(
        C.CatalogSimilarSchema,
        await browserApi.GET("/api/v1/catalog/similar", {
          params: { query: queryOf(C.CatalogSimilarQuerySchema, query), header },
        }),
      ),
    compare: async (query) => {
      const { products, vaccines, unitId } = parseInput(C.CatalogCompareQuerySchema, query);
      return parseData(
        C.CatalogCompareSchema,
        await browserApi.GET("/api/v1/catalog/compare", {
          params: {
            query: {
              unitId,
              ...(products?.length ? { products: products.join(",") } : {}),
              ...(vaccines?.length ? { vaccines: vaccines.join(",") } : {}),
            },
            header,
          },
        }),
      );
    },
    detail: async (id, query) =>
      parseData(
        C.CatalogVaccineDetailSchema,
        await browserApi.GET("/api/v1/catalog/vaccines/{id}", context(id, query)),
      ),
    stock: async (id, query) =>
      parseData(C.CatalogStockSchema, await browserApi.GET("/api/v1/catalog/vaccines/{id}/stock", context(id, query))),
    commercial: async (id, query) =>
      parseData(
        C.CatalogCommercialSchema,
        await browserApi.GET("/api/v1/catalog/vaccines/{id}/commercial", context(id, query)),
      ),
    integrations: async (id, query) =>
      parseData(
        C.CatalogIntegrationsSchema,
        await browserApi.GET("/api/v1/catalog/vaccines/{id}/integrations", context(id, query)),
      ),
    clinical: async (id, query) =>
      parseData(
        C.CatalogClinicalSchema,
        await browserApi.GET("/api/v1/catalog/vaccines/{id}/clinical", context(id, query)),
      ),
    history: async (id, query) =>
      parseData(
        C.CatalogHistoryPageSchema,
        await browserApi.GET("/api/v1/catalog/vaccines/{id}/history", {
          params: { ...byId(id), query: queryOf(C.CatalogHistoryQuerySchema, query) },
        }),
      ),
    updateAliases: async (id, input) =>
      parseData(
        C.VaccineSchema,
        await browserApi.PUT("/api/v1/catalog/vaccines/{id}/aliases", {
          params: byId(id),
          body: parseInput(C.CatalogAliasesUpdateRequestSchema, input),
        }),
      ),
    uploadImage: async (productId, file, input) =>
      parseData(
        C.CatalogImageSchema,
        await browserApi.PUT("/api/v1/catalog/products/{id}/image", {
          params: {
            path: { id: pathId(productId) },
            query: parseInput(C.CatalogImageQuerySchema, input),
            header: { ...header, "Content-Type": file.type } as never,
          },
          // O corpo vai como os próprios bytes do arquivo.
          body: file as never,
          bodySerializer: (body: unknown) => body as Blob,
        }),
      ),
    removeImage: async (productId, input) => {
      await browserApi.DELETE("/api/v1/catalog/products/{id}/image", {
        params: { ...byId(productId), query: parseInput(C.CatalogSeenQuerySchema, input) },
      });
    },
    saveLeaflet: async (productId, input) =>
      parseData(
        C.CatalogLeafletSchema,
        await browserApi.PUT("/api/v1/catalog/products/{id}/leaflet", {
          params: byId(productId),
          body: parseInput(C.CatalogLeafletRequestSchema, input),
        }),
      ),
    removeLeaflet: async (productId, input) => {
      await browserApi.DELETE("/api/v1/catalog/products/{id}/leaflet", {
        params: { ...byId(productId), query: parseInput(C.CatalogSeenQuerySchema, input) },
      });
    },
    createSheet: async (vaccineId, input) =>
      parseData(
        C.CatalogClinicalSheetSchema,
        await browserApi.POST("/api/v1/catalog/vaccines/{id}/clinical-sheets", {
          params: { path: { id: pathId(vaccineId) }, header: creationHeaders(session) },
          body: parseInput(C.CatalogClinicalCreateRequestSchema, input),
        }),
      ),
    updateSheet: async (id, input) =>
      parseData(
        C.CatalogClinicalSheetSchema,
        await browserApi.PATCH("/api/v1/catalog/clinical-sheets/{id}", {
          params: byId(id),
          body: parseInput(C.CatalogClinicalUpdateRequestSchema, input),
        }),
      ),
    submitSheet: async (id, input) =>
      parseData(
        C.CatalogClinicalSheetSchema,
        await browserApi.POST("/api/v1/catalog/clinical-sheets/{id}/submit", {
          params: byId(id),
          body: parseInput(C.VersionedRequestSchema, input),
        }),
      ),
    returnSheet: async (id, input) =>
      parseData(
        C.CatalogClinicalSheetSchema,
        await browserApi.POST("/api/v1/catalog/clinical-sheets/{id}/return", {
          params: byId(id),
          body: parseInput(C.CatalogClinicalReturnRequestSchema, input),
        }),
      ),
    publishSheet: async (id, input) =>
      parseData(
        C.CatalogClinicalSheetSchema,
        await browserApi.POST("/api/v1/catalog/clinical-sheets/{id}/publish", {
          params: byId(id),
          body: parseInput(C.VersionedRequestSchema, input),
        }),
      ),
    discardSheet: async (id, input) =>
      parseData(
        C.CatalogClinicalSheetSchema,
        await browserApi.POST("/api/v1/catalog/clinical-sheets/{id}/discard", {
          params: byId(id),
          body: parseInput(C.VersionedRequestSchema, input),
        }),
      ),
  };
}
