// Referência: M03/M04 3.5.
//
// Fachada de dados de fornecedores da rede (M03 2.4.3, rotas da seção 4.1). Ler: `suppliers.read`;
// gerir: `suppliers.manage` de rede.
//
// - Sem AFE, licença sanitária ou validade da licença desde a 0.13.1 (proprietário, 23/11/2026): a
//   licença não recusa mais pedido nem põe o recebimento em quarentena (decisão 5 revogada).
// - O contato comercial é dado de pessoa natural (LGPD): só na tela do fornecedor, nunca em URL,
//   console ou storage.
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

export interface SuppliersData {
  /** `GET /suppliers` (cursor; situação e busca por razão social, nome fantasia ou CNPJ). */
  list(query: C.SupplierListQuery): Promise<C.SupplierPage>;
  /** `GET /suppliers/:id`. */
  get(id: string): Promise<C.Supplier>;
  /** (0.69.0, ADR-0054) `GET /suppliers/:id/note-hint` (`suppliers.manage`): UF, inscrição estadual e regime da última nota em XML. */
  noteHint(id: string): Promise<C.SupplierNoteHint>;
  /** `POST /suppliers` → 201 (`Idempotency-Key` obrigatório; `supplier.cnpj_duplicate`). */
  create(input: C.SupplierCreateRequest): Promise<C.Supplier>;
  /** `PATCH /suppliers/:id` com `version` (o CNPJ não muda). */
  update(id: string, input: C.SupplierUpdateRequest): Promise<C.Supplier>;
  /** `POST /suppliers/:id/deactivate` com `version`. */
  deactivate(id: string, input: C.VersionedRequest): Promise<C.Supplier>;
  /** `POST /suppliers/:id/reactivate` com `version`. */
  reactivate(id: string, input: C.VersionedRequest): Promise<C.Supplier>;
  /**
   * (0.39.0, ADR-0037) `POST /suppliers/cnpj-lookup` (`suppliers.manage`, rede): o fornecedor já cadastrado
   * (`existing`) ou os dados da Receita para preencher o cadastro (`receita`). Nada é gravado. Erros:
   * `legal_entity.receita_not_found` (422), `legal_entity.receita_unavailable` (503),
   * `supplier.cnpj_lookup_limit_reached` (429, com `retryAfterSeconds`) e `validation_failed` (CNPJ inválido).
   */
  lookupCnpj(cnpj: string): Promise<C.SupplierCnpjLookup>;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createSuppliersData(session: C.SessionContext): SuppliersData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ path: { id: pathId(id) }, header });
  return {
    list: async (query) =>
      parseData(
        C.SupplierPageSchema,
        await browserApi.GET("/api/v1/suppliers", {
          params: { query: queryOf(C.SupplierListQuerySchema, query), header },
        }),
      ),
    get: async (id) =>
      parseData(C.SupplierSchema, await browserApi.GET("/api/v1/suppliers/{id}", { params: byId(id) })),
    noteHint: async (id) =>
      parseData(
        C.SupplierNoteHintSchema,
        await browserApi.GET("/api/v1/suppliers/{id}/note-hint", { params: byId(id) }),
      ),
    create: async (input) =>
      parseData(
        C.SupplierSchema,
        await browserApi.POST("/api/v1/suppliers", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.SupplierCreateRequestSchema, input),
        }),
      ),
    update: async (id, input) =>
      parseData(
        C.SupplierSchema,
        await browserApi.PATCH("/api/v1/suppliers/{id}", {
          params: byId(id),
          body: parseInput(C.SupplierUpdateRequestSchema, input),
        }),
      ),
    deactivate: async (id, input) =>
      parseData(
        C.SupplierSchema,
        await browserApi.POST("/api/v1/suppliers/{id}/deactivate", {
          params: byId(id),
          body: parseInput(C.VersionedRequestSchema, input),
        }),
      ),
    reactivate: async (id, input) =>
      parseData(
        C.SupplierSchema,
        await browserApi.POST("/api/v1/suppliers/{id}/reactivate", {
          params: byId(id),
          body: parseInput(C.VersionedRequestSchema, input),
        }),
      ),
    lookupCnpj: async (cnpj) =>
      parseData(
        C.SupplierCnpjLookupSchema,
        await browserApi.POST("/api/v1/suppliers/cnpj-lookup", {
          params: { header },
          body: parseInput(C.SupplierCnpjLookupRequestSchema, { cnpj }),
        }),
      ),
  };
}
