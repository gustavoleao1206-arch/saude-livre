// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M09, ADR-0016). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados dos PACOTES DE VACINAÇÃO: o catálogo da rede (composição com versões), o termo do pacote e a troca
// de vacina de uma dose do pacote. O resto do pacote passa pelas fachadas que já existem:
// - preço: `features/sales/data.ts` (`createPrice` e `priceHistory` com `itemKind: 'package'`; a lista vigente traz o
//   pacote);
// - venda: `features/sales/data.ts` (`create`/`update` com o item `{ itemKind: 'package', itemId, beneficiaryPersonId,
//   quantity: 1 }`; o item volta com `package` — versão, termo e avisos);
// - doses: `entitlements({ unitId, saleId | personId })` traz `package` (pacote, posição, doses da vacina, preço avulso,
//   rateio e a previsão `dueAt`);
// - cancelamento: `createRequest(saleId, { kind: 'cancellation', items: [{ itemId, quantity, entitlementIds }], … })`,
//   com a devolução calculada por `packageRefundCents` de `@sl/contracts` (a mesma conta da API).
//
// Permissões: ler `packages.read` (Recepção, Caixa, Gerente e Administrador); gerir o catálogo e o termo
// `packages.manage` (rede, Administrador); pedir a troca `sales.write`; aprovar `sales.approve` (outra pessoa, na fila
// de aprovações que já existe).
//
// Pela API real, com o cliente do navegador (cookies first-party, anti-CSRF, erros como `ProblemError`), `X-Unit-Id`
// da unidade ativa e `Idempotency-Key` nova a cada ação. Nos testes de componente, o mock `@/mocks/packages/data`
// (a criar na T-0027) substitui este módulo.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface PackagesData {
  offers(unitId: string): Promise<C.PackageOfferBook>;
  /** `GET /vaccine-packages?q&status&cursor&limit`: com a composição atual, em ordem de nome. */
  list(query: C.VaccinePackageListQuery): Promise<C.VaccinePackagePage>;
  /** `GET /vaccine-packages/:id`: com todas as versões da composição, da mais nova para a mais antiga. */
  get(id: string): Promise<C.VaccinePackageDetail>;
  /** `POST /vaccine-packages` → 201 (`packages.manage`): com a primeira composição; nome único (`package.name_duplicate`). */
  create(input: C.VaccinePackageCreateRequest, key?: string): Promise<C.VaccinePackageDetail>;
  /** `PATCH /vaccine-packages/:id`: nome, descrição e faixa etária, com a versão do cadastro. */
  update(id: string, input: C.VaccinePackageUpdateRequest): Promise<C.VaccinePackageDetail>;
  /** `POST /vaccine-packages/:id/versions`: composição nova (a próxima versão); igual à atual é recusada. */
  createVersion(id: string, input: C.VaccinePackageVersionCreateRequest): Promise<C.VaccinePackageDetail>;
  /** `POST /vaccine-packages/:id/deactivate`: não entra em venda nova. */
  deactivate(id: string, input: C.VaccinePackageStatusRequest): Promise<C.VaccinePackageDetail>;
  /** `POST /vaccine-packages/:id/reactivate`. */
  reactivate(id: string, input: C.VaccinePackageStatusRequest): Promise<C.VaccinePackageDetail>;

  /** `GET /package-terms`: publicados (`current` = o que a venda grava); rascunhos só para `packages.manage`. */
  terms(): Promise<C.PackageTermList>;
  /** `POST /package-terms` → 201: rascunho da próxima versão. */
  draftTerm(input: C.PackageTermDraftRequest): Promise<C.PackageTerm>;
  /** `POST /package-terms/:id/publish`: rascunho → publicado (o texto nunca muda). */
  publishTerm(id: string): Promise<C.PackageTerm>;

  /**
   * `POST /sales/:id/package-swap` → 201 (`sales.write`): pedido `package_swap` para trocar a vacina de uma dose
   * PENDENTE do pacote por outra da mesma linha do cartão (`package.swap_other_line`), sem diferença de preço. Aprovar e
   * recusar: `approveRequest` e `rejectRequest` de `features/sales/data.ts`.
   */
  requestSwap(saleId: string, input: C.SalePackageSwapRequest): Promise<C.SaleRequest>;
  /**
   * `GET /dose-entitlements/:id/package-swap-options` (`sales.write`): as vacinas ativas da mesma linha do cartão da dose,
   * menos a atual. É a lista do diálogo de troca (quem vende não lê o catálogo do estoque).
   */
  swapOptions(entitlementId: string): Promise<C.PackageSwapOptions>;

  // (0.19.0 a 0.19.2, T-0036) Pedido do proprietário de 28/11/2026: o modelo completo, a ficha e os relatórios.
  /**
   * `POST /vaccine-packages/:id/duplicate` → 201 (`packages.manage`): pacote novo com a composição e as condições
   * (prazo de uso e unidades) da versão atual de outro; nome único (`package.name_duplicate`).
   */
  duplicate(id: string, input: C.VaccinePackageDuplicateRequest): Promise<C.VaccinePackageDetail>;
  /**
   * `GET /vaccine-packages/:id/pricing?unitId=` (`packages.read`): resumo comercial na unidade, pela versão atual —
   * avulso × doses, a soma, o preço do pacote e o desconto em reais e % (nulos quando falta preço).
   */
  pricing(id: string, unitId: string): Promise<C.VaccinePackagePricing>;
  /**
   * `GET /patients/:id/packages?unitId=` (`sales.read` ou `applications.write` na unidade; LEITURA AUDITADA): "Meus
   * pacotes" — os pacotes da pessoa vendidos na unidade e os que valem nela (Q1), com uma linha por dose.
   */
  statement(personId: string, unitId: string): Promise<C.PatientPackageList>;
  /** `GET /package-reports/summary` (`sales.read` ou `reports.read` na unidade): o resumo dos pacotes no período. */
  report(query: C.PackageReportQuery): Promise<C.PackageReport>;
  /** `GET /package-reports/demand` (`stock.read`, `sales.read` ou `reports.read`): a demanda para as compras. */
  demand(query: C.PackageDemandQuery): Promise<C.PackageDemand>;
}

export function createPackagesData(session: C.SessionContext): PackagesData {
  const header = unitHeaders(session);
  return {
    offers: async (unitId) =>
      parseData(
        C.PackageOfferBookSchema,
        await browserApi.GET("/api/v1/vaccine-packages/offers", {
          params: { query: { unitId: pathId(unitId) }, header },
        }),
      ),
    list: async (query) =>
      parseData(
        C.VaccinePackagePageSchema,
        await browserApi.GET("/api/v1/vaccine-packages", {
          params: { query: queryOf(C.VaccinePackageListQuerySchema, query), header },
        }),
      ),
    get: async (id) =>
      parseData(
        C.VaccinePackageDetailSchema,
        await browserApi.GET("/api/v1/vaccine-packages/{id}", { params: { path: { id: pathId(id) }, header } }),
      ),
    create: async (input, key) =>
      parseData(
        C.VaccinePackageDetailSchema,
        await browserApi.POST("/api/v1/vaccine-packages", {
          params: { header: key ? { ...header, "Idempotency-Key": pathId(key) } : creationHeaders(session) },
          body: parseInput(C.VaccinePackageCreateRequestSchema, input),
        }),
      ),
    update: async (id, input) =>
      parseData(
        C.VaccinePackageDetailSchema,
        await browserApi.PATCH("/api/v1/vaccine-packages/{id}", {
          params: { path: { id: pathId(id) }, header },
          body: parseInput(C.VaccinePackageUpdateRequestSchema, input),
        }),
      ),
    createVersion: async (id, input) =>
      parseData(
        C.VaccinePackageDetailSchema,
        await browserApi.POST("/api/v1/vaccine-packages/{id}/versions", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.VaccinePackageVersionCreateRequestSchema, input),
        }),
      ),
    deactivate: async (id, input) =>
      parseData(
        C.VaccinePackageDetailSchema,
        await browserApi.POST("/api/v1/vaccine-packages/{id}/deactivate", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.VaccinePackageStatusRequestSchema, input),
        }),
      ),
    reactivate: async (id, input) =>
      parseData(
        C.VaccinePackageDetailSchema,
        await browserApi.POST("/api/v1/vaccine-packages/{id}/reactivate", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.VaccinePackageStatusRequestSchema, input),
        }),
      ),
    terms: async () =>
      parseData(C.PackageTermListSchema, await browserApi.GET("/api/v1/package-terms", { params: { header } })),
    draftTerm: async (input) =>
      parseData(
        C.PackageTermSchema,
        await browserApi.POST("/api/v1/package-terms", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.PackageTermDraftRequestSchema, input),
        }),
      ),
    publishTerm: async (id) =>
      parseData(
        C.PackageTermSchema,
        await browserApi.POST("/api/v1/package-terms/{id}/publish", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
        }),
      ),
    requestSwap: async (saleId, input) =>
      parseData(
        C.SaleRequestSchema,
        await browserApi.POST("/api/v1/sales/{id}/package-swap", {
          params: { path: { id: pathId(saleId) }, header: creationHeaders(session) },
          body: parseInput(C.SalePackageSwapRequestSchema, input),
        }),
      ),
    swapOptions: async (entitlementId) =>
      parseData(
        C.PackageSwapOptionsSchema,
        await browserApi.GET("/api/v1/dose-entitlements/{id}/package-swap-options", {
          params: { path: { id: pathId(entitlementId) }, header },
        }),
      ),
    duplicate: async (id, input) =>
      parseData(
        C.VaccinePackageDetailSchema,
        await browserApi.POST("/api/v1/vaccine-packages/{id}/duplicate", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.VaccinePackageDuplicateRequestSchema, input),
        }),
      ),
    pricing: async (id, unitId) =>
      parseData(
        C.VaccinePackagePricingSchema,
        await browserApi.GET("/api/v1/vaccine-packages/{id}/pricing", {
          params: {
            path: { id: pathId(id) },
            query: queryOf(C.VaccinePackagePricingQuerySchema, { unitId }),
            header,
          },
        }),
      ),
    statement: async (personId, unitId) =>
      parseData(
        C.PatientPackageListSchema,
        await browserApi.GET("/api/v1/patients/{id}/packages", {
          params: { path: { id: pathId(personId) }, query: queryOf(C.PatientPackagesQuerySchema, { unitId }), header },
        }),
      ),
    report: async (query) =>
      parseData(
        C.PackageReportSchema,
        await browserApi.GET("/api/v1/package-reports/summary", {
          params: { query: queryOf(C.PackageReportQuerySchema, query), header },
        }),
      ),
    demand: async (query) =>
      parseData(
        C.PackageDemandSchema,
        await browserApi.GET("/api/v1/package-reports/demand", {
          params: { query: queryOf(C.PackageDemandQuerySchema, query), header },
        }),
      ),
  };
}
