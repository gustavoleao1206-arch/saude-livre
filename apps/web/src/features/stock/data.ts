// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M03/M04 3.5). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados do ESTOQUE de vacinas (M04, rotas da seção 4.3; ADR-0010). Saldo sempre em DOSES
// por unidade × lote, igual à soma do livro-razão. Erros chegam como `ProblemError` (`stock.*`,
// `resource.version_conflict`, …).
//
// Permissões (2.3): ler `stock.read`; receber/recusar/devolver/saldo inicial `stock.receive`; perda
// `stock.loss`; bloqueio manual `stock.block`; qualidade `stock.quality.release`; aprovar pedidos
// do estoque e inventário `stock.adjust` (nunca quem pediu ou contou); contar `stock.count`; mínimos
// `stock.settings.manage`; recolhimento `stock.recall.manage` (rede).
//
// Integração (C-11): pela API real, com o cliente do navegador (cookies first-party, anti-CSRF,
// erros como `ProblemError`), `X-Unit-Id` da unidade ativa e `Idempotency-Key` nova em cada
// criação. Corpos e filtros passam pelo esquema do contrato antes da rede; ids fora do formato
// UUID viram `resource.not_found` sem chamar a API. Nos testes de componente, `src/test/setup.ts`
// troca esta fachada pela API fictícia em memória `@/mocks/supplies/stock`; nos E2E com mocks, a
// mesma API fictícia responde por HTTP (`e2e/support/fake-supplies-api.ts`).
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface StockData {
  // --- Saldo e razão ---
  /** `GET /stock/summary?unitId=`: por vacina, com o próximo lote do FEFO e o mínimo. */
  summary(query: C.StockSummaryQuery): Promise<C.StockSummaryList>;
  /** `GET /stock/balances` (cursor): por lote, na ordem FEFO. */
  balances(query: C.StockBalanceListQuery): Promise<C.StockBalancePage>;
  /** `GET /stock/balances/network`: consolidado da rede (só `stock.read` de rede, decisão 13). */
  networkSummary(): Promise<C.StockNetworkSummaryList>;
  /** `GET /stock/movements` (cursor): livro-razão. */
  movements(query: C.StockMovementListQuery): Promise<C.StockMovementPage>;
  /** `GET /stock/alerts`: validade, mínimo, recolhimento, temperatura, pendências. */
  alerts(query: C.StockAlertListQuery): Promise<C.StockAlertList>;

  // --- Recebimento (2.4.5) ---
  /** `GET /stock/receipts` (cursor). */
  receipts(query: C.StockReceiptListQuery): Promise<C.StockReceiptPage>;
  /** `GET /stock/receipts/:id`. */
  receipt(id: string): Promise<C.StockReceipt>;
  /**
   * `GET /stock/receipts/options?unitId=&issuerCnpj=` (`stock.receive`, 0.4.3): o fornecedor do CNPJ do
   * emitente (nulo = não cadastrado) e os itens com saldo a receber dos pedidos dele na unidade. É a
   * fonte do formulário de recebimento: o Aplicador não lê fornecedores nem compras (2.3).
   */
  receiptOptions(query: C.StockReceiptOptionsQuery): Promise<C.StockReceiptOptions>;
  /** `POST /stock/receipts` → 201 (`Idempotency-Key`; uma transação com lotes, entradas e recusas). */
  createReceipt(input: C.StockReceiptCreateRequest): Promise<C.StockReceipt>;

  // --- Pedidos com controle duplo (2.4.6, 2.4.8, 2.4.14) ---
  /** `POST /stock/receipts/:id/reversal`: pede o estorno de um recebimento lançado por engano. */
  requestReversal(receiptId: string, input: C.StockReceiptReversalRequest): Promise<C.StockRequest>;
  /** `POST /stock/returns`: devolução ao fornecedor com a NF de devolução. */
  requestReturn(input: C.StockSupplierReturnRequest): Promise<C.StockRequest>;
  /** `POST /stock/openings`: saldo inicial da implantação. */
  requestOpening(input: C.StockOpeningRequest): Promise<C.StockRequest>;
  /** `POST /stock/lots/:id/expiry-correction`: validade digitada errada. */
  requestExpiryCorrection(lotId: string, input: C.StockLotExpiryCorrectionRequest): Promise<C.StockRequest>;
  /** `GET /stock/requests` (cursor; fila `awaitingMyDecision`). */
  requests(query: C.StockRequestListQuery): Promise<C.StockRequestPage>;
  /** `POST /stock/requests/:id/approve` (`stock.adjust`, outra pessoa). */
  approveRequest(id: string, input: C.StockRequestDecisionRequest): Promise<C.StockRequest>;
  /** `POST /stock/requests/:id/reject` (motivo). */
  rejectRequest(id: string, input: C.StockRequestRejectRequest): Promise<C.StockRequest>;

  // --- Perdas, bloqueios e recolhimentos (2.4.8, 2.4.9) ---
  /** `POST /stock/losses`: lançada até o limite do dia; acima, vira pedido de perda (doses bloqueadas). */
  recordLoss(input: C.StockLossCreateRequest): Promise<C.StockLossResult>;
  /** `GET /stock/blocks` (cursor). */
  blocks(query: C.StockBlockListQuery): Promise<C.StockBlockPage>;
  /** `POST /stock/blocks`: bloqueio manual (`stock.block`) ou por excursão (`stock.quality.release`). */
  createBlock(input: C.StockBlockCreateRequest): Promise<C.StockBlock>;
  /** `POST /stock/blocks/:id/release` (`Idempotency-Key`): devolve doses ao disponível (permissão da origem). */
  releaseBlock(id: string, input: C.StockBlockReleaseRequest): Promise<C.StockBlock>;
  /** `GET /stock/recalls` (cursor). */
  recalls(query: C.StockRecallListQuery): Promise<C.StockRecallPage>;
  /** `POST /stock/recalls` (`stock.recall.manage`, rede): bloqueia saldos atuais e entradas futuras. */
  createRecall(input: C.StockRecallCreateRequest): Promise<C.StockRecall>;
  /** `POST /stock/recalls/:id/end`. */
  endRecall(id: string, input: C.StockRecallEndRequest): Promise<C.StockRecall>;

  // --- Inventário (2.4.10, contagem cega) ---
  /** `GET /stock/inventories` (cursor). */
  inventories(query: C.StockInventoryListQuery): Promise<C.StockInventoryPage>;
  /** `GET /stock/inventories/:id` (esperado e diferença nulos enquanto aberto). */
  inventory(id: string): Promise<C.StockInventory>;
  /** `POST /stock/inventories` (`stock.count`; um em andamento por unidade). */
  openInventory(input: C.StockInventoryCreateRequest): Promise<C.StockInventory>;
  /** `PUT /stock/inventories/:id/counts` (`stock.count`). */
  saveCounts(id: string, input: C.StockInventoryCountsRequest): Promise<C.StockInventory>;
  /** `POST /stock/inventories/:id/submit`. */
  submitInventory(id: string, input: C.VersionedRequest): Promise<C.StockInventory>;
  /** `POST /stock/inventories/:id/approve` (`stock.adjust`, quem não contou): gera os ajustes. */
  approveInventory(id: string, input: C.VersionedRequest): Promise<C.StockInventory>;
  /** `POST /stock/inventories/:id/cancel` (motivo; a contagem já enviada, só quem aprova e não contou — 0.40.0). */
  cancelInventory(id: string, input: C.StockInventoryCancelRequest): Promise<C.StockInventory>;
  /**
   * `GET /stock/open-vials` (cursor; 0.40.0, ADR-0038): os frascos multidose da situação pedida (abertos, por
   * padrão), com as doses que restam e se venceram.
   */
  openVials(query: C.StockOpenVialListQuery): Promise<C.StockOpenVialPage>;

  // --- Estoque mínimo (decisão 12) ---
  /** `GET /stock/minimums?unitId=`. */
  minimums(query: C.StockSummaryQuery): Promise<C.StockMinimumList>;
  /** `PUT /stock/minimums` (`stock.settings.manage`): substitui os mínimos da unidade. */
  updateMinimums(input: C.StockMinimumsUpdateRequest): Promise<C.StockMinimumList>;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createStockData(session: C.SessionContext): StockData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ path: { id: pathId(id) }, header });
  return {
    summary: async (query) =>
      parseData(
        C.StockSummaryListSchema,
        await browserApi.GET("/api/v1/stock/summary", {
          params: { query: queryOf(C.StockSummaryQuerySchema, query), header },
        }),
      ),
    balances: async (query) =>
      parseData(
        C.StockBalancePageSchema,
        await browserApi.GET("/api/v1/stock/balances", {
          params: { query: queryOf(C.StockBalanceListQuerySchema, query), header },
        }),
      ),
    networkSummary: async () =>
      parseData(
        C.StockNetworkSummaryListSchema,
        await browserApi.GET("/api/v1/stock/balances/network", { params: { header } }),
      ),
    movements: async (query) =>
      parseData(
        C.StockMovementPageSchema,
        await browserApi.GET("/api/v1/stock/movements", {
          params: { query: queryOf(C.StockMovementListQuerySchema, query), header },
        }),
      ),
    alerts: async (query) =>
      parseData(
        C.StockAlertListSchema,
        await browserApi.GET("/api/v1/stock/alerts", {
          params: { query: queryOf(C.StockAlertListQuerySchema, query), header },
        }),
      ),

    receipts: async (query) =>
      parseData(
        C.StockReceiptPageSchema,
        await browserApi.GET("/api/v1/stock/receipts", {
          params: { query: queryOf(C.StockReceiptListQuerySchema, query), header },
        }),
      ),
    receipt: async (id) =>
      parseData(C.StockReceiptSchema, await browserApi.GET("/api/v1/stock/receipts/{id}", { params: byId(id) })),
    receiptOptions: async (query) =>
      parseData(
        C.StockReceiptOptionsSchema,
        await browserApi.GET("/api/v1/stock/receipts/options", {
          params: { query: queryOf(C.StockReceiptOptionsQuerySchema, query), header },
        }),
      ),
    createReceipt: async (input) =>
      parseData(
        C.StockReceiptSchema,
        await browserApi.POST("/api/v1/stock/receipts", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.StockReceiptCreateRequestSchema, input),
        }),
      ),

    requestReversal: async (receiptId, input) =>
      parseData(
        C.StockRequestSchema,
        await browserApi.POST("/api/v1/stock/receipts/{id}/reversal", {
          params: { path: { id: pathId(receiptId) }, header: creationHeaders(session) },
          body: parseInput(C.StockReceiptReversalRequestSchema, input),
        }),
      ),
    requestReturn: async (input) =>
      parseData(
        C.StockRequestSchema,
        await browserApi.POST("/api/v1/stock/returns", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.StockSupplierReturnRequestSchema, input),
        }),
      ),
    requestOpening: async (input) =>
      parseData(
        C.StockRequestSchema,
        await browserApi.POST("/api/v1/stock/openings", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.StockOpeningRequestSchema, input),
        }),
      ),
    requestExpiryCorrection: async (lotId, input) =>
      parseData(
        C.StockRequestSchema,
        await browserApi.POST("/api/v1/stock/lots/{id}/expiry-correction", {
          params: { path: { id: pathId(lotId) }, header: creationHeaders(session) },
          body: parseInput(C.StockLotExpiryCorrectionRequestSchema, input),
        }),
      ),
    requests: async (query) =>
      parseData(
        C.StockRequestPageSchema,
        await browserApi.GET("/api/v1/stock/requests", {
          params: { query: queryOf(C.StockRequestListQuerySchema, query), header },
        }),
      ),
    approveRequest: async (id, input) =>
      parseData(
        C.StockRequestSchema,
        await browserApi.POST("/api/v1/stock/requests/{id}/approve", {
          params: byId(id),
          body: parseInput(C.StockRequestDecisionRequestSchema, input),
        }),
      ),
    rejectRequest: async (id, input) =>
      parseData(
        C.StockRequestSchema,
        await browserApi.POST("/api/v1/stock/requests/{id}/reject", {
          params: byId(id),
          body: parseInput(C.StockRequestRejectRequestSchema, input),
        }),
      ),

    recordLoss: async (input) =>
      parseData(
        C.StockLossResultSchema,
        await browserApi.POST("/api/v1/stock/losses", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.StockLossCreateRequestSchema, input),
        }),
      ),
    blocks: async (query) =>
      parseData(
        C.StockBlockPageSchema,
        await browserApi.GET("/api/v1/stock/blocks", {
          params: { query: queryOf(C.StockBlockListQuerySchema, query), header },
        }),
      ),
    createBlock: async (input) =>
      parseData(
        C.StockBlockSchema,
        await browserApi.POST("/api/v1/stock/blocks", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.StockBlockCreateRequestSchema, input),
        }),
      ),
    releaseBlock: async (id, input) =>
      parseData(
        C.StockBlockSchema,
        await browserApi.POST("/api/v1/stock/blocks/{id}/release", {
          // Liberação parcial: a chave impede liberar duas vezes numa repetição de rede.
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.StockBlockReleaseRequestSchema, input),
        }),
      ),
    recalls: async (query) =>
      parseData(
        C.StockRecallPageSchema,
        await browserApi.GET("/api/v1/stock/recalls", {
          params: { query: queryOf(C.StockRecallListQuerySchema, query), header },
        }),
      ),
    createRecall: async (input) =>
      parseData(
        C.StockRecallSchema,
        await browserApi.POST("/api/v1/stock/recalls", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.StockRecallCreateRequestSchema, input),
        }),
      ),
    endRecall: async (id, input) =>
      parseData(
        C.StockRecallSchema,
        await browserApi.POST("/api/v1/stock/recalls/{id}/end", {
          params: byId(id),
          body: parseInput(C.StockRecallEndRequestSchema, input),
        }),
      ),

    inventories: async (query) =>
      parseData(
        C.StockInventoryPageSchema,
        await browserApi.GET("/api/v1/stock/inventories", {
          params: { query: queryOf(C.StockInventoryListQuerySchema, query), header },
        }),
      ),
    inventory: async (id) =>
      parseData(C.StockInventorySchema, await browserApi.GET("/api/v1/stock/inventories/{id}", { params: byId(id) })),
    openInventory: async (input) =>
      parseData(
        C.StockInventorySchema,
        await browserApi.POST("/api/v1/stock/inventories", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.StockInventoryCreateRequestSchema, input),
        }),
      ),
    saveCounts: async (id, input) =>
      parseData(
        C.StockInventorySchema,
        await browserApi.PUT("/api/v1/stock/inventories/{id}/counts", {
          params: byId(id),
          body: parseInput(C.StockInventoryCountsRequestSchema, input),
        }),
      ),
    submitInventory: async (id, input) =>
      parseData(
        C.StockInventorySchema,
        await browserApi.POST("/api/v1/stock/inventories/{id}/submit", {
          params: byId(id),
          body: parseInput(C.VersionedRequestSchema, input),
        }),
      ),
    approveInventory: async (id, input) =>
      parseData(
        C.StockInventorySchema,
        await browserApi.POST("/api/v1/stock/inventories/{id}/approve", {
          params: byId(id),
          body: parseInput(C.VersionedRequestSchema, input),
        }),
      ),
    cancelInventory: async (id, input) =>
      parseData(
        C.StockInventorySchema,
        await browserApi.POST("/api/v1/stock/inventories/{id}/cancel", {
          params: byId(id),
          body: parseInput(C.StockInventoryCancelRequestSchema, input),
        }),
      ),
    openVials: async (query) =>
      parseData(
        C.StockOpenVialPageSchema,
        await browserApi.GET("/api/v1/stock/open-vials", {
          params: { query: queryOf(C.StockOpenVialListQuerySchema, query), header },
        }),
      ),

    minimums: async (query) =>
      parseData(
        C.StockMinimumListSchema,
        await browserApi.GET("/api/v1/stock/minimums", {
          params: { query: queryOf(C.StockSummaryQuerySchema, query), header },
        }),
      ),
    updateMinimums: async (input) =>
      parseData(
        C.StockMinimumListSchema,
        await browserApi.PUT("/api/v1/stock/minimums", {
          params: { header },
          body: parseInput(C.StockMinimumsUpdateRequestSchema, input),
        }),
      ),
  };
}
