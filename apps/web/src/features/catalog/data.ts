// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M03/M04 3.5). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados do catálogo de vacinas da rede (M04 2.4.2, rotas da seção 4.1): vacinas e
// apresentações comerciais. Ler: `stock.read`; gerir: `stock.catalog.manage` de rede (MFA).
// Até a integração (C-11), delega à API fictícia em memória `@/mocks/supplies/catalog` (T-0008);
// a C-11 troca o corpo pela API real, sem mudar esta interface. Erros chegam como `ProblemError`.
//
// - Toda alteração envia a `version` lida (`resource.version_conflict` se outra pessoa mudou).
// - Depois do primeiro uso (`locked`), fatores, faixa e validade depois de aberto não mudam
//   (`catalog.locked_after_use`).
import type * as C from "@sl/contracts";
import { createCatalogMock } from "@/mocks/supplies/catalog";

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
  return createCatalogMock(session);
}
