// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M03/M04 3.5). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados do ESTOQUE de vacinas (M04, rotas da seção 4.3; ADR-0010). Saldo sempre em DOSES
// por unidade × lote, igual à soma do livro-razão. Até a integração (C-11), delega à API fictícia em
// memória `@/mocks/supplies/stock` (T-0009); a C-11 troca o corpo pela API real, sem mudar a
// interface. Erros chegam como `ProblemError` (`stock.*`, `resource.version_conflict`, …).
//
// Permissões (2.3): ler `stock.read`; receber/recusar/devolver/saldo inicial `stock.receive`; perda
// `stock.loss`; bloqueio manual `stock.block`; qualidade `stock.quality.release`; aprovar pedidos
// do estoque e inventário `stock.adjust` (nunca quem pediu ou contou); contar `stock.count`; mínimos
// `stock.settings.manage`; recolhimento `stock.recall.manage` (rede).
import type * as C from "@sl/contracts";
import { createStockMock } from "@/mocks/supplies/stock";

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
  /** `GET /stock/alerts`: validade, mínimo, recolhimento, licença, temperatura, pendências. */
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
  /** `POST /stock/blocks/:id/release`: devolve doses ao disponível (permissão da origem). */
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
  /** `POST /stock/inventories/:id/cancel` (motivo). */
  cancelInventory(id: string, input: C.StockInventoryCancelRequest): Promise<C.StockInventory>;

  // --- Estoque mínimo (decisão 12) ---
  /** `GET /stock/minimums?unitId=`. */
  minimums(query: C.StockSummaryQuery): Promise<C.StockMinimumList>;
  /** `PUT /stock/minimums` (`stock.settings.manage`): substitui os mínimos da unidade. */
  updateMinimums(input: C.StockMinimumsUpdateRequest): Promise<C.StockMinimumList>;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createStockData(session: C.SessionContext): StockData {
  return createStockMock(session);
}
