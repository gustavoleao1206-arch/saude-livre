// Referência: M03/M04 3.5.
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
//
// (ADR-0037, etapa 2) Leitura da DANFE pela foto ou pelo PDF no recebimento: `readReceiptDocument` envia os próprios
// bytes e devolve o RASCUNHO do recebimento (o mesmo `NfeDraft` da leitura do XML; nada é recebido). As funções de
// apoio ficam no fim deste arquivo. Nenhum dado do documento vai para console, storage ou URL.
//
// (ADR-0045, etapa 2; 0.51.0) Automação: leitura do código (GS1), casamento dos itens da nota, códigos do fornecedor,
// central de reservas e saídas. O código lido vai no CORPO do POST (pode ter o separador GS), nunca na URL.
//
// (ADR-0045, etapa 3; 0.53.0) Inteligência comercial e financeira: mínimo sugerido, sugestão de transferência,
// comparativo de fornecedores, parâmetros de margem do CNPJ, rentabilidade e curva ABC. Tudo é LEITURA, menos os
// parâmetros do CNPJ: nenhuma rota daqui muda mínimo, preço de venda, pedido ou transferência.
//
// (0.57.0, ADR-0045) Cadastro pendente do saldo inicial: `requestOpening` aceita `pendingLines` (vacina, descrição de
// origem, código antigo, lote e validade só quando se sabem); depois da aprovação, `pendingItems`/`pendingItem` e
// `requestPendingCompletion` (o lote real, aprovado por outra pessoa). O inventário conta o pendente
// (`{ pendingItemId, countedDoses }`).
//
// (ADR-0045, etapa 4; 0.54.0) Gestão sanitária. Bloquear é fácil e liberar é difícil: a quarentena (`createBlock` com
// `origin: "quarantine"` e o motivo) e os bloqueios de temperatura terminam só pela avaliação técnica (`evaluateBlock`,
// `stock.quality.release`, com justificativa e documento); `releaseBlock` e `recordLoss` com o bloqueio respondem
// `stock.evaluation_required`. Descarte formal das perdas físicas (`createDisposal`; o extravio não entra), central de
// perdas, rastreabilidade do lote, relatório do recolhimento e arquivos (PDF ou imagem até 5 MB, conferidos pelo
// conteúdo na API). Os arquivos vão como os próprios bytes e voltam como `Blob`; o conteúdo nunca vai para console,
// storage ou URL. As pessoas vacinadas só vêm para quem tem a permissão, e a consulta é auditada na API.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData, parseInput } from "@/lib/api/response";
import { uploadNfe } from "@/features/fiscal/nfe-upload";
import { receiptDocumentFileProblem, receiptDocumentFileType } from "./receipt-files";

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

  // --- Central do estoque (ADR-0045, etapa 1; 0.50.0) ---
  /**
   * `GET /stock/center` (`stock.read` em cada unidade): indicadores, linhas unidade × vacina, consolidado por vacina
   * (com mais de uma unidade), faixas de validade e comparação de unidades. Sem `unitId`, todas as unidades em que o
   * usuário lê o estoque. `money` (e os valores das faixas e unidades) vem `null` sem `stock.costs.read` em todas elas:
   * esconda as colunas de dinheiro, nunca mostre zero. Erros: `validation_failed` (`unitId` sem leitura ou
   * `periodDays` fora de 30/90/180/365).
   */
  center(query: C.StockCenterQuery): Promise<C.StockCenter>;
  /**
   * `GET /stock/center/lots` (`stock.read`): lote a lote, na ordem FEFO, com faixa, situação das doses, origens dos
   * bloqueios, origem pela nota, razão do lote e doses em risco de vencer. Filtros opcionais: `unitId`, `vaccineId`,
   * `band`, `periodDays`. `financial: false` = sem valores.
   */
  centerLots(query: C.StockCenterLotsQuery): Promise<C.StockCenterLotList>;

  // --- Automação operacional (ADR-0045, etapa 2; 0.51.0) ---
  /**
   * `POST /stock/scan` (`stock.read` na unidade): lê o código do frasco ou da caixa (GS1 DataMatrix/GS1-128 com o
   * separador GS, a forma com parênteses, o QR do GS1 Digital Link, o EAN/GTIN simples ou o lote digitado) e confere com
   * o cadastro e os lotes da unidade. Não lança nada: a tela usa o resultado para PREENCHER o campo (o lote da
   * aplicação, da contagem, da transferência ou do recebimento) e mostra `warnings` antes de a pessoa confirmar. Use
   * `C.parseGs1` na tela para a leitura local (sem rede) quando só precisar do lote e da validade.
   */
  scan(input: C.StockScanRequest): Promise<C.StockScanResult>;
  /**
   * `POST /stock/receipts/match` (`stock.receive` na unidade): a apresentação de cada item da nota (código memorizado do
   * fornecedor, GTIN, registro ANVISA). `productId` nulo = a pessoa escolhe (com `suggestions`); `conflict` = o código
   * memorizado e o GTIN/registro discordam (mostre o aviso e as duas opções). Nunca escolha pelo nome.
   */
  matchReceiptItems(input: C.StockReceiptMatchRequest): Promise<C.StockReceiptMatch>;
  /** `GET /stock/supplier-codes` (`stock.catalog.manage`, rede): os vínculos código do fornecedor → apresentação. */
  supplierCodes(query: C.StockSupplierCodeListQuery): Promise<C.StockSupplierCodeList>;
  /** `DELETE /stock/supplier-codes/:id` → 204 (`stock.catalog.manage`): desfaz o vínculo (auditado). */
  removeSupplierCode(id: string): Promise<void>;
  /**
   * `GET /stock/reservations` (`stock.read`; sem `unitId`, todas as unidades que a pessoa lê): as reservas ativas da
   * agenda com os avisos, o resumo, as doses por vacina e o reservado sem dono (`mismatches`, deve vir vazio).
   * `patientName` nulo = sem `patients.read` na unidade (mostre "Paciente" sem nome). Só leitura: as ações ficam na
   * agenda (link para o agendamento).
   */
  reservations(query: C.StockReservationsQuery): Promise<C.StockReservationList>;
  /**
   * `GET /stock/outflows` (cursor; `stock.read`): as saídas do físico por tipo, com a origem, o custo (só com
   * `financial`), os totais do período inteiro e os estornos de aplicação. Período padrão de 30 dias; até 366
   * (`validation_failed` em `from`).
   */
  outflows(query: C.StockOutflowsQuery): Promise<C.StockOutflowPage>;

  // --- Inteligência comercial e financeira (ADR-0045, etapa 3; 0.53.0) ---
  /**
   * `GET /stock/minimums/suggestions` (`stock.read` na unidade): o mínimo, o ideal e o máximo SUGERIDOS por vacina, com
   * a metodologia (nível de serviço, z, ciclo) e as entradas da conta. `state` diferente de `ok` = sem sugestão (mostre
   * o motivo, nunca um número). Não grava: "Aplicar" chama `updateMinimums` com o que a pessoa confirmou, e só aparece
   * com `canApply`. `leadTimeDays` é o prazo informado na tela (vale quando não há prazo medido, ou com
   * `leadTimeOverride`).
   */
  minimumSuggestions(query: C.StockMinimumSuggestionQuery): Promise<C.StockMinimumSuggestionList>;
  /**
   * `GET /stock/transfer-suggestions` (`stock.read` nas unidades): falta × sobra entre as unidades que a pessoa lê, com
   * os lotes pelo FEFO e os motivos. Nada é solicitado: "Pedir transferência" abre o pedido de sempre, preenchido, e só
   * aparece com `canRequest` (o envio direto, com `canDispatch`). `avoidedPurchase` nulo = sem `stock.costs.read`
   * nas duas unidades (não mostre valor).
   */
  transferSuggestions(query: C.StockTransferSuggestionQuery): Promise<C.StockTransferSuggestionList>;
  /**
   * `GET /stock/supplier-comparison` (`stock.costs.read`): o histórico dos recebimentos por vacina e fornecedor.
   * Mostre o aviso fixo "valores históricos dos recebimentos, não são cotações" e o melhor em cada critério
   * (`bestIn`); sem nota única.
   */
  supplierComparison(query: C.StockSupplierComparisonQuery): Promise<C.StockSupplierComparison>;
  /**
   * (ADR-0053, 0.67.0) `GET /stock/costs` (`stock.costs.read`): o custo médio por apresentação e CNPJ e os lotes com
   * doses sem custo, da unidade ou de todas em que a pessoa vê custos.
   */
  costs(query: C.StockCostListQuery): Promise<C.StockCostList>;
  /**
   * (ADR-0053) `POST /stock/costs/inform` (`stock.adjust` e `stock.costs.read` na unidade): o custo por dose de todas as
   * doses sem custo de um lote. `doses` é o que a pessoa viu; se mudou, `stock.cost_changed`.
   */
  informCost(input: C.StockCostInformRequest): Promise<C.StockCostPosition>;
  // --- Insumos (0.70.0, ADR-0054 §11) ---
  /** `GET /stock/consumables?unitId=` (`stock.read`): o saldo da unidade; valores nulos sem `stock.costs.read`. */
  consumableStock(query: C.ConsumableStockQuery): Promise<C.ConsumableStock>;
  /** `GET /stock/consumables/movements` (cursor): do mais recente ao mais antigo. */
  consumableMovements(query: C.ConsumableMovementListQuery): Promise<C.ConsumableMovementPage>;
  /** `POST /stock/consumables/outputs` (`stock.loss`): uso ou perda (`consumable.insufficient`). */
  recordConsumableOutput(input: C.ConsumableOutputRequest): Promise<C.ConsumableMovements>;
  /** `POST /stock/consumables/openings` (`stock.receive`): o que já estava na unidade, com o custo, uma vez por insumo. */
  openConsumables(input: C.ConsumableOpeningRequest): Promise<C.ConsumableMovements>;
  /** `POST /stock/consumables/counts` (`stock.count`): `expected` é o saldo da tela (`consumable.count_changed`). */
  countConsumables(input: C.ConsumableCountRequest): Promise<C.ConsumableMovements>;
  /** `POST /stock/consumables/movements/:id/reverse` (`stock.adjust`): a entrada por nota sai pelo recebimento. */
  reverseConsumableMovement(id: string, input: C.ConsumableReverseRequest): Promise<C.ConsumableMovements>;
  /**
   * `GET /stock/margin-settings` (`stock.costs.read` ou `sales.prices.manage`): os parâmetros de cada CNPJ (`settings`
   * nulo = ainda não cadastrados) e a configuração fiscal como referência. Editar só com `canManage`.
   */
  marginSettings(): Promise<C.StockMarginSettingsList>;
  /**
   * `PUT /stock/margin-settings/:legalEntityId` (`sales.prices.manage` de rede): grava os parâmetros do CNPJ (sem
   * `version` na primeira vez; depois, a versão lida, ou `resource.version_conflict`). Auditado. Não muda preço.
   */
  updateMarginSettings(
    legalEntityId: string,
    input: C.StockMarginSettingsUpdateRequest,
  ): Promise<C.StockMarginSettings>;
  /**
   * `GET /stock/profitability` (`stock.costs.read`): margens do estoque (potencial) e das vendas do período
   * (realizado). `targetPrice` é SUGESTÃO; o preço muda só na tela de preços. `notes` traz os avisos (estimativas,
   * CNPJ sem parâmetros, custo ausente): mostre todos.
   */
  profitability(query: C.StockProfitabilityQuery): Promise<C.StockProfitability>;
  /**
   * `GET /stock/abc` (`stock.read`; os critérios em dinheiro pedem `stock.costs.read`): a curva ABC pelo critério
   * escolhido. `money` diz se `value`/`total` são reais ("123.45") ou doses.
   */
  abc(query: C.StockAbcQuery): Promise<C.StockAbc>;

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
  /**
   * `POST /stock/receipts` → 201 (`Idempotency-Key`; uma transação com lotes, entradas e recusas). `key` repete a chave
   * do envio anterior quando a resposta se perdeu: a API devolve a mesma entrada, sem lançar as doses duas vezes.
   */
  createReceipt(input: C.StockReceiptCreateRequest, key?: string): Promise<C.StockReceipt>;
  // --- Conferência em andamento (0.81.0, ADR-0061): não movimenta o estoque ---
  /** `GET /stock/receipt-drafts?unitId=` (`stock.read`): as notas em conferência; abrir só com `canResume`. */
  receiptDrafts(query: C.StockReceiptDraftListQuery): Promise<C.StockReceiptDraftList>;
  /** `GET /stock/receipt-drafts/:id` (`stock.receive`): a conferência completa, para continuar. */
  receiptDraft(id: string): Promise<C.StockReceiptDraft>;
  /** `POST /stock/receipt-drafts` → 201 (`stock.receipt_draft_exists`, com `existingId` quando a pessoa pode abrir). */
  createReceiptDraft(input: C.StockReceiptDraftCreateRequest, key?: string): Promise<C.StockReceiptDraft>;
  /** `PUT /stock/receipt-drafts/:id` com a versão lida (`resource.version_conflict`: outra tela salvou antes). */
  updateReceiptDraft(id: string, input: C.StockReceiptDraftUpdateRequest): Promise<C.StockReceiptDraft>;
  /** `DELETE /stock/receipt-drafts/:id?version=` → 204: descarta a versão vista (auditado), sem mexer no estoque. */
  discardReceiptDraft(id: string, version: number): Promise<void>;
  /**
   * `POST /stock/receipts/read-document` (`stock.receive` na unidade ativa; ADR-0037, etapa 2): lê a foto ou o PDF da
   * DANFE e devolve o RASCUNHO do recebimento, sem receber nada. Preencha o formulário com
   * `draftFields(draft.nfe, products)` e use `draft.productSuggestions` nos itens sem produto; mostre
   * `receiptDocumentMessages(draft)`. Na foto, a chave lida pelo código de barras no navegador vale mais
   * (`withAccessKey`). Erros: `document.file_invalid` (422, também antes da rede, com o motivo em `detail`),
   * `validation_failed` (a unidade ativa sem `stock.receive`), 413 (grande demais).
   */
  readReceiptDocument(file: File): Promise<C.StockReceiptDocumentDraft>;
  /**
   * `POST /fiscal/nfe-documents?unitId=` (ADR-0054): guarda o XML da nota pela unidade ativa, para a conferência do
   * recebimento e da transferência. Recusas: `fiscal.nfe_*`.
   */
  storeNfe(file: File): Promise<C.NfeDocumentStored>;
  /** `GET /stock/receipts/read-document/status` (`stock.receive`): se a leitura por IA está ligada e o uso no mês. */
  receiptDocumentStatus(): Promise<C.DocumentReadingStatus>;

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

  // --- (0.57.0) Cadastro pendente do saldo inicial ---
  /**
   * `GET /stock/pending-items` (cursor; sem `status`, os abertos): as doses que entraram no saldo inicial sem a
   * apresentação (e, às vezes, sem lote e validade). Somam no físico e no valor, mas não são lote: não se reservam,
   * aplicam, vendem nem transferem. `totalDosesRemaining` soma todas as páginas (aviso da implantação).
   */
  pendingItems(query: C.StockPendingItemListQuery): Promise<C.StockPendingItemPage>;
  /** `GET /stock/pending-items/:id`: o registro com o razão dele (saldo inicial, completar, inventário). */
  pendingItem(id: string): Promise<C.StockPendingItemDetail>;
  /**
   * `POST /stock/pending-items/:id/completion` (`stock.receive`): pede o lote real de parte ou de todas as doses, para
   * outra pessoa com `stock.adjust` aprovar (`approveRequest`). Apresentação da mesma vacina; validade passada entra
   * bloqueada como vencido. Erros: `stock.pending_item_closed`, `stock.pending_completion_open`,
   * `stock.pending_doses_exceeded`, `stock.lot_mismatch`.
   */
  requestPendingCompletion(id: string, input: C.StockPendingCompletionRequest): Promise<C.StockRequest>;

  // --- Perdas, bloqueios e recolhimentos (2.4.8, 2.4.9) ---
  /**
   * `POST /stock/losses`: lançada até o limite do dia; acima, vira pedido de perda (doses bloqueadas). Com um bloqueio de
   * quarentena ou de temperatura (ADR-0045 etapa 4): `stock.evaluation_required` (o descarte é pela `evaluateBlock`).
   */
  recordLoss(input: C.StockLossCreateRequest): Promise<C.StockLossResult>;
  /** `GET /stock/blocks` (cursor). */
  blocks(query: C.StockBlockListQuery): Promise<C.StockBlockPage>;
  /**
   * `POST /stock/blocks`: bloquear é fácil (ADR-0045 etapa 4). Quem tem `stock.block` bloqueia em qualquer origem
   * (manual, quarentena com `quarantineReason`, excursão com `equipmentId`/`readingId`); quem só tem
   * `stock.quality.release` bloqueia as de qualidade. As reservas da agenda que não cabem saem do lote (as de horário
   * mais distante primeiro) e vão para outro pelo FEFO, quando há (`affectedAppointments`).
   */
  createBlock(input: C.StockBlockCreateRequest): Promise<C.StockBlock>;
  /**
   * `POST /stock/blocks/:id/release` (`Idempotency-Key`): devolve doses ao disponível (permissão da origem). Quarentena
   * e temperatura: `stock.evaluation_required` (terminam só pela `evaluateBlock`).
   */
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

  // --- Estoque mínimo (decisão 12), ideal e máximo (ADR-0045, 0.50.0) ---
  /** `GET /stock/minimums?unitId=` (com `idealDoses` e `maxDoses`, `null` = não definido). */
  minimums(query: C.StockSummaryQuery): Promise<C.StockMinimumList>;
  /**
   * `PUT /stock/minimums` (`stock.settings.manage`): substitui os mínimos da unidade. Ideal e máximo opcionais, com
   * mínimo ≤ ideal ≤ máximo (`validation_failed` em `minimums.N.idealDoses` ou `minimums.N.maxDoses`).
   */
  updateMinimums(input: C.StockMinimumsUpdateRequest): Promise<C.StockMinimumList>;

  // --- Gestão sanitária (ADR-0045, etapa 4; 0.54.0) ---
  /**
   * `GET /stock/blocks/:id` (`stock.read` na unidade do bloqueio): o bloqueio, as avaliações técnicas, os agendamentos
   * cujas reservas ele liberou (com a reserva que cada item tem agora, ou `null` = "sem dose"; `patientName` só com
   * `patients.read` na unidade), o equipamento que o motivou e `canEvaluate`. Erros: `resource.not_found`.
   */
  blockDetail(id: string): Promise<C.StockBlockDetail>;
  /**
   * `POST /stock/blocks/:id/evaluations` → 201 (`stock.quality.release` na unidade do bloqueio; `Idempotency-Key`): a
   * avaliação técnica da quarentena e dos bloqueios de temperatura. `release` devolve as doses ao disponível;
   * `discard` registra a perda com o bloqueio (`lossReason` obrigatório; acima do limite do dia vira o pedido de perda
   * em `loss.request`). Erros: `stock.block_origin_forbidden` (origem que não se avalia), `stock.insufficient_available`
   * (bloqueio encerrado ou doses demais), `stock.lot_expired` e `stock.lot_recalled` (liberar), `access.forbidden`,
   * `resource.not_found`, `validation_failed` (justificativa de 10 a 2.000 caracteres, documento de 3 a 300).
   */
  evaluateBlock(id: string, input: C.StockBlockEvaluationRequest): Promise<C.StockBlockEvaluationResult>;
  /**
   * `PUT /stock/lot-locations` (`stock.temperature.record` na unidade): o equipamento em que o lote fica guardado
   * (repetir o mesmo não muda nada). Erros: `validation_failed` em `equipmentId` (equipamento inativo ou de outra
   * unidade) ou `lotId` (lote sem estoque na unidade).
   */
  setLotLocation(input: C.StockLotLocationRequest): Promise<C.StockLotLocation>;
  /**
   * `GET /stock/losses/summary` (`stock.read` nas unidades; sem `unitId`, todas as que a pessoa lê): a central de
   * perdas do período por mês, ano, vacina, unidade, motivo e fornecedor, com as divergências negativas do inventário
   * aprovado. Custos `null` sem `stock.costs.read` em todas as unidades (`financial: false`): esconda, nunca mostre
   * zero. `awaitingDisposal` conta todas as perdas físicas sem descarte. Erros: `validation_failed` (`to` antes de
   * `from`, unidade sem leitura).
   */
  lossSummary(query: C.StockLossSummaryQuery): Promise<C.StockLossSummary>;
  /**
   * `GET /stock/disposals/pending?unitId&days` (`stock.read`; 180 dias por padrão): as perdas físicas da unidade ainda
   * sem descarte registrado, da mais nova para a mais antiga (o extravio não entra).
   */
  pendingDisposals(query: C.StockPendingDisposalQuery): Promise<C.StockPendingDisposalList>;
  /** `GET /stock/disposals` (cursor; `stock.read`; filtros `unitId`, `from` e `to` pela data do descarte). */
  disposals(query: C.StockDisposalListQuery): Promise<C.StockDisposalPage>;
  /**
   * `POST /stock/disposals` → 201 (`stock.loss` na unidade; `Idempotency-Key`): o destino das perdas físicas escolhidas
   * (coleta com a empresa, devolução ao fabricante, vigilância sanitária ou outro com a descrição). Erros:
   * `stock.disposal_invalid` (422, `movementIds`: perda de outra unidade, extravio ou já descartada),
   * `validation_failed` (`disposedOn` no futuro ou antes da perda; empresa ou descrição faltando).
   */
  createDisposal(input: C.StockDisposalCreateRequest): Promise<C.StockDisposal>;
  /**
   * `POST /stock/disposals/:id/cancel` → 200 (`stock.adjust` na unidade; `Idempotency-Key`): o registro fica, com o
   * motivo, e as perdas voltam a aguardar destinação. Erros: `stock.disposal_cancelled` (409), `access.forbidden`.
   */
  cancelDisposal(id: string, input: C.StockDisposalCancelRequest): Promise<C.StockDisposal>;
  /**
   * `GET /stock/lots/:id/trace` (`stock.read`; auditada): por onde o lote passou nas unidades que a pessoa lê
   * (recebimentos, saldos, transferências, bloqueios e avaliações, recolhimentos, descartes e aplicações por unidade).
   * `people` só nas unidades com `applications.read` (`peopleRestricted` = faltou a permissão em alguma).
   */
  lotTrace(lotId: string): Promise<C.StockLotTrace>;
  /**
   * `GET /stock/recalls/:id/report` (`stock.read`; auditado): o relatório do recolhimento para o responsável técnico.
   * As pessoas vacinadas antes do recolhimento só com `applications.read` e `patients.read` na unidade; o aviso é feito
   * pela equipe (não há envio automático).
   */
  recallReport(recallId: string): Promise<C.StockRecallReport>;
  /** `GET /stock/attachments?ownerType&ownerId` (`stock.read` na unidade do registro): os arquivos, na ordem de envio. */
  attachments(query: C.StockAttachmentListQuery): Promise<C.StockAttachmentList>;
  /**
   * `POST /stock/attachments?ownerType&ownerId&fileName` → 201 (`Idempotency-Key`): o arquivo de um descarte
   * (`stock.loss`), de uma avaliação técnica (`stock.quality.release`) ou de uma ocorrência do equipamento
   * (`stock.temperature.record`). O corpo são os próprios bytes, com o `Content-Type` do arquivo; o nome vai sem o
   * caminho. PDF, JPEG, PNG ou WebP até 5 MB: fora disso, `stock.attachment_invalid` antes da rede (a API confere de
   * novo pelo conteúdo). Erros: `stock.attachment_limit` (409, 5 por registro), `stock.disposal_cancelled` (409),
   * `access.forbidden`, `resource.not_found`.
   */
  uploadAttachment(query: C.StockAttachmentListQuery, file: File): Promise<C.StockAttachment>;
  /**
   * `GET /stock/attachments/:id/file` (`stock.read` na unidade do registro; CSRF também na leitura): o arquivo e o nome
   * dado pela API (sempre como anexo). Salve com um link `download`; nunca abra o conteúdo na página.
   */
  downloadAttachment(id: string): Promise<{ blob: Blob; fileName: string }>;

  // ---------------------------------------------------------------- inteligência gerencial (ADR-0045, etapa 5)

  /**
   * `GET /stock/alert-rules` (`stock.read`): a regra de cada tipo de alerta, na ordem do catálogo (os de custo só com
   * `stock.costs.read`). `canManage` = a pessoa muda as regras (`stock.settings.manage` na rede toda).
   */
  alertRules(): Promise<C.StockAlertRuleList>;
  /**
   * `PUT /stock/alert-rules/:kind` (gestor da rede; auditado): ligado, prioridade (`null` = a padrão) e limite (`null` =
   * o padrão). Erros: `stock.alert_rule_locked` (409, os de segurança), `validation_failed` (`threshold` fora da faixa;
   * `enabled` nos alertas da rotina dos avisos), `access.forbidden`.
   */
  updateAlertRule(kind: C.StockAlertKind, input: C.StockAlertRuleUpdate): Promise<C.StockAlertRule>;
  /** `GET /stock/routines` (`stock.read`): as 12 rotinas, o período atual, a última execução e se dá para reprocessar. */
  routines(): Promise<C.StockRoutineList>;
  /** `GET /stock/routines/runs` (cursor; `stock.read`; filtro `routine`): as execuções, as mais novas primeiro. */
  routineRuns(query: C.StockRoutineRunListQuery): Promise<C.StockRoutineRunPage>;
  /**
   * `POST /stock/routines/:routine/run` → 200 (gestor da rede; auditado): roda o período atual na hora e devolve a
   * execução terminada (concluída ou falha, com o código). Erros (409): `stock.routine_not_due`, `stock.routine_done`,
   * `stock.routine_running`; `access.forbidden`.
   */
  runRoutine(routine: C.StockRoutine): Promise<C.StockRoutineRun>;
  /**
   * `GET /stock/daily-summary?unitId` (`stock.read`): o resumo do dia pelas rotinas concluídas hoje (`missing` = as que
   * ainda não rodaram; `date` nulo = nada ainda). Sem `unitId`, todas as unidades que a pessoa lê.
   */
  dailySummary(query: C.StockDailySummaryQuery): Promise<C.StockDailySummary>;
  /** `GET /stock/scheduled-reports` (cursor; `stock.read`; filtro `kind`): rentabilidade e fornecedores só com custos. */
  scheduledReports(query: C.StockScheduledReportListQuery): Promise<C.StockScheduledReportPage>;
  /**
   * `GET /stock/scheduled-reports/:id` (`stock.read`): as linhas das unidades que a pessoa lê (`unitsHidden`), sem as
   * colunas de custo sem `stock.costs.read` (`costsHidden`). Erros: `resource.not_found`.
   */
  scheduledReport(id: string): Promise<C.StockScheduledReport>;
  /** `GET /stock/scheduled-reports/:id/export` (`reports.export`; auditado e limitado por hora): o CSV. */
  exportScheduledReport(id: string): Promise<{ blob: Blob; fileName: string }>;
  /**
   * `GET /stock/audit/movements` (cursor; `stock.read`; últimos 30 dias por padrão, até 366): cada movimento com o
   * saldo do lote antes e depois, o documento, quem registrou e quem autorizou. Erros: `validation_failed` (`from`
   * depois de `to`, período longo demais, unidade sem leitura).
   */
  auditMovements(query: C.StockAuditMovementQuery): Promise<C.StockAuditMovementPage>;
  /** `GET /stock/audit/movements/export` (`reports.export`; até 20 mil linhas; auditado e limitado): o CSV. */
  exportAuditMovements(query: C.StockAuditMovementQuery): Promise<{ blob: Blob; fileName: string }>;
  /**
   * `GET /stock/insights` (`stock.read`; 6, 12 ou 24 meses; uma vacina ou todas): entradas e saídas, físico, valor e
   * custo médio no fim do mês, preço de aquisição, vendas por mês e a previsão de 30 dias (estimativa, com o método).
   * Valores de custo nulos sem `stock.costs.read` em todas as unidades (`financial`). Erros: `validation_failed`.
   */
  insights(query: C.StockInsightsQuery): Promise<C.StockInsights>;
  /**
   * `GET /stock/assistant/:question` (`stock.read`; as de custo, `stock.costs.read`): a resposta de uma pergunta da
   * lista fechada, com a fonte, o método, o período, as unidades e a tela de origem. Só informa. Erros:
   * `access.forbidden` (pergunta de custo sem custos), `validation_failed`.
   */
  assistantAnswer(question: C.StockAssistantQuestion, query: C.StockAssistantQuery): Promise<C.StockAssistantAnswer>;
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
    center: async (query) =>
      parseData(
        C.StockCenterSchema,
        await browserApi.GET("/api/v1/stock/center", {
          params: { query: queryOf(C.StockCenterQuerySchema, query), header },
        }),
      ),
    centerLots: async (query) =>
      parseData(
        C.StockCenterLotListSchema,
        await browserApi.GET("/api/v1/stock/center/lots", {
          params: { query: queryOf(C.StockCenterLotsQuerySchema, query), header },
        }),
      ),
    scan: async (input) =>
      parseData(
        C.StockScanResultSchema,
        await browserApi.POST("/api/v1/stock/scan", {
          params: { header },
          body: parseInput(C.StockScanRequestSchema, input),
        }),
      ),
    matchReceiptItems: async (input) =>
      parseData(
        C.StockReceiptMatchSchema,
        await browserApi.POST("/api/v1/stock/receipts/match", {
          params: { header },
          body: parseInput(C.StockReceiptMatchRequestSchema, input),
        }),
      ),
    supplierCodes: async (query) =>
      parseData(
        C.StockSupplierCodeListSchema,
        await browserApi.GET("/api/v1/stock/supplier-codes", {
          params: { query: queryOf(C.StockSupplierCodeListQuerySchema, query), header },
        }),
      ),
    removeSupplierCode: async (id) => {
      await browserApi.DELETE("/api/v1/stock/supplier-codes/{id}", { params: byId(id) });
    },
    reservations: async (query) =>
      parseData(
        C.StockReservationListSchema,
        await browserApi.GET("/api/v1/stock/reservations", {
          params: { query: queryOf(C.StockReservationsQuerySchema, query), header },
        }),
      ),
    outflows: async (query) =>
      parseData(
        C.StockOutflowPageSchema,
        await browserApi.GET("/api/v1/stock/outflows", {
          params: { query: queryOf(C.StockOutflowsQuerySchema, query), header },
        }),
      ),
    minimumSuggestions: async (query) =>
      parseData(
        C.StockMinimumSuggestionListSchema,
        await browserApi.GET("/api/v1/stock/minimums/suggestions", {
          params: { query: queryOf(C.StockMinimumSuggestionQuerySchema, query), header },
        }),
      ),
    transferSuggestions: async (query) =>
      parseData(
        C.StockTransferSuggestionListSchema,
        await browserApi.GET("/api/v1/stock/transfer-suggestions", {
          params: { query: queryOf(C.StockTransferSuggestionQuerySchema, query), header },
        }),
      ),
    supplierComparison: async (query) =>
      parseData(
        C.StockSupplierComparisonSchema,
        await browserApi.GET("/api/v1/stock/supplier-comparison", {
          params: { query: queryOf(C.StockSupplierComparisonQuerySchema, query), header },
        }),
      ),
    costs: async (query) =>
      parseData(
        C.StockCostListSchema,
        await browserApi.GET("/api/v1/stock/costs", {
          params: { query: queryOf(C.StockCostListQuerySchema, query), header },
        }),
      ),
    informCost: async (input) =>
      parseData(
        C.StockCostPositionSchema,
        await browserApi.POST("/api/v1/stock/costs/inform", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.StockCostInformRequestSchema, input),
        }),
      ),
    consumableStock: async (query) =>
      parseData(
        C.ConsumableStockSchema,
        await browserApi.GET("/api/v1/stock/consumables", {
          params: { query: queryOf(C.ConsumableStockQuerySchema, query), header },
        }),
      ),
    consumableMovements: async (query) =>
      parseData(
        C.ConsumableMovementPageSchema,
        await browserApi.GET("/api/v1/stock/consumables/movements", {
          params: { query: queryOf(C.ConsumableMovementListQuerySchema, query), header },
        }),
      ),
    recordConsumableOutput: async (input) =>
      parseData(
        C.ConsumableMovementsSchema,
        await browserApi.POST("/api/v1/stock/consumables/outputs", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.ConsumableOutputRequestSchema, input),
        }),
      ),
    openConsumables: async (input) =>
      parseData(
        C.ConsumableMovementsSchema,
        await browserApi.POST("/api/v1/stock/consumables/openings", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.ConsumableOpeningRequestSchema, input),
        }),
      ),
    countConsumables: async (input) =>
      parseData(
        C.ConsumableMovementsSchema,
        await browserApi.POST("/api/v1/stock/consumables/counts", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.ConsumableCountRequestSchema, input),
        }),
      ),
    reverseConsumableMovement: async (id, input) =>
      parseData(
        C.ConsumableMovementsSchema,
        await browserApi.POST("/api/v1/stock/consumables/movements/{id}/reverse", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.ConsumableReverseRequestSchema, input),
        }),
      ),
    marginSettings: async () =>
      parseData(
        C.StockMarginSettingsListSchema,
        await browserApi.GET("/api/v1/stock/margin-settings", { params: { header } }),
      ),
    updateMarginSettings: async (legalEntityId, input) =>
      parseData(
        C.StockMarginSettingsSchema,
        await browserApi.PUT("/api/v1/stock/margin-settings/{legalEntityId}", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header },
          body: parseInput(C.StockMarginSettingsUpdateRequestSchema, input),
        }),
      ),
    profitability: async (query) =>
      parseData(
        C.StockProfitabilitySchema,
        await browserApi.GET("/api/v1/stock/profitability", {
          params: { query: queryOf(C.StockProfitabilityQuerySchema, query), header },
        }),
      ),
    abc: async (query) =>
      parseData(
        C.StockAbcSchema,
        await browserApi.GET("/api/v1/stock/abc", {
          params: { query: queryOf(C.StockAbcQuerySchema, query), header },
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
    createReceipt: async (input, key) =>
      parseData(
        C.StockReceiptSchema,
        await browserApi.POST("/api/v1/stock/receipts", {
          params: { header: { ...creationHeaders(session), ...(key ? { "Idempotency-Key": key } : {}) } },
          body: parseInput(C.StockReceiptCreateRequestSchema, input),
        }),
      ),
    receiptDrafts: async (query) =>
      parseData(
        C.StockReceiptDraftListSchema,
        await browserApi.GET("/api/v1/stock/receipt-drafts", {
          params: { query: queryOf(C.StockReceiptDraftListQuerySchema, query), header },
        }),
      ),
    receiptDraft: async (id) =>
      parseData(
        C.StockReceiptDraftSchema,
        await browserApi.GET("/api/v1/stock/receipt-drafts/{id}", { params: byId(id) }),
      ),
    createReceiptDraft: async (input, key) =>
      parseData(
        C.StockReceiptDraftSchema,
        await browserApi.POST("/api/v1/stock/receipt-drafts", {
          params: { header: { ...creationHeaders(session), ...(key ? { "Idempotency-Key": key } : {}) } },
          body: parseInput(C.StockReceiptDraftCreateRequestSchema, input),
        }),
      ),
    updateReceiptDraft: async (id, input) =>
      parseData(
        C.StockReceiptDraftSchema,
        await browserApi.PUT("/api/v1/stock/receipt-drafts/{id}", {
          params: byId(id),
          body: parseInput(C.StockReceiptDraftUpdateRequestSchema, input),
        }),
      ),
    discardReceiptDraft: async (id, version) => {
      await browserApi.DELETE("/api/v1/stock/receipt-drafts/{id}", {
        params: { ...byId(id), query: queryOf(C.StockReceiptDraftDiscardQuerySchema, { version }) },
      });
    },
    readReceiptDocument: async (file) => {
      const problem = receiptDocumentFileProblem(file);
      if (problem) throw new ProblemError(problemFromCode("document.file_invalid", { detail: problem }));
      const type = receiptDocumentFileType(file)!;
      const [draft, key] = await Promise.all([
        (async () =>
          parseData(
            C.StockReceiptDocumentDraftSchema,
            await browserApi.POST("/api/v1/stock/receipts/read-document", {
              params: { header: { ...header, "Content-Type": type } as never },
              // O corpo vai como os próprios bytes do arquivo.
              body: file as never,
              bodySerializer: (body: unknown) => body as Blob,
            }),
          ))(),
        type === "application/pdf" ? Promise.resolve(null) : detectAccessKey(file),
      ]);
      return key ? withAccessKey(draft, key) : draft;
    },
    storeNfe: (file) => uploadNfe(session, session.activeUnitId, file),
    receiptDocumentStatus: async () =>
      parseData(
        C.DocumentReadingStatusSchema,
        await browserApi.GET("/api/v1/stock/receipts/read-document/status", { params: { header } }),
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
    pendingItems: async (query) =>
      parseData(
        C.StockPendingItemPageSchema,
        await browserApi.GET("/api/v1/stock/pending-items", {
          params: { query: queryOf(C.StockPendingItemListQuerySchema, query), header },
        }),
      ),
    pendingItem: async (id) =>
      parseData(
        C.StockPendingItemDetailSchema,
        await browserApi.GET("/api/v1/stock/pending-items/{id}", { params: byId(id) }),
      ),
    requestPendingCompletion: async (id, input) =>
      parseData(
        C.StockRequestSchema,
        await browserApi.POST("/api/v1/stock/pending-items/{id}/completion", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.StockPendingCompletionRequestSchema, input),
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

    blockDetail: async (id) =>
      parseData(C.StockBlockDetailSchema, await browserApi.GET("/api/v1/stock/blocks/{id}", { params: byId(id) })),
    evaluateBlock: async (id, input) =>
      parseData(
        C.StockBlockEvaluationResultSchema,
        await browserApi.POST("/api/v1/stock/blocks/{id}/evaluations", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.StockBlockEvaluationRequestSchema, input),
        }),
      ),
    setLotLocation: async (input) =>
      parseData(
        C.StockLotLocationSchema,
        await browserApi.PUT("/api/v1/stock/lot-locations", {
          params: { header },
          body: parseInput(C.StockLotLocationRequestSchema, input),
        }),
      ),
    lossSummary: async (query) =>
      parseData(
        C.StockLossSummarySchema,
        await browserApi.GET("/api/v1/stock/losses/summary", {
          params: { query: queryOf(C.StockLossSummaryQuerySchema, query), header },
        }),
      ),
    pendingDisposals: async (query) =>
      parseData(
        C.StockPendingDisposalListSchema,
        await browserApi.GET("/api/v1/stock/disposals/pending", {
          params: { query: queryOf(C.StockPendingDisposalQuerySchema, query), header },
        }),
      ),
    disposals: async (query) =>
      parseData(
        C.StockDisposalPageSchema,
        await browserApi.GET("/api/v1/stock/disposals", {
          params: { query: queryOf(C.StockDisposalListQuerySchema, query), header },
        }),
      ),
    createDisposal: async (input) =>
      parseData(
        C.StockDisposalSchema,
        await browserApi.POST("/api/v1/stock/disposals", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.StockDisposalCreateRequestSchema, input),
        }),
      ),
    cancelDisposal: async (id, input) =>
      parseData(
        C.StockDisposalSchema,
        await browserApi.POST("/api/v1/stock/disposals/{id}/cancel", {
          // Cancelar duas vezes numa repetição de rede devolve o mesmo resultado.
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.StockDisposalCancelRequestSchema, input),
        }),
      ),
    lotTrace: async (lotId) =>
      parseData(C.StockLotTraceSchema, await browserApi.GET("/api/v1/stock/lots/{id}/trace", { params: byId(lotId) })),
    recallReport: async (recallId) =>
      parseData(
        C.StockRecallReportSchema,
        await browserApi.GET("/api/v1/stock/recalls/{id}/report", { params: byId(recallId) }),
      ),
    attachments: async (query) =>
      parseData(
        C.StockAttachmentListSchema,
        await browserApi.GET("/api/v1/stock/attachments", {
          params: { query: queryOf(C.StockAttachmentListQuerySchema, query), header },
        }),
      ),
    uploadAttachment: async (query, file) => {
      const type = stockAttachmentType(file);
      if (!type) throw new ProblemError(problemFromCode("stock.attachment_invalid", { detail: ATTACHMENT_RULE }));
      const params = queryOf(C.StockAttachmentUploadQuerySchema, { ...query, fileName: attachmentName(file.name) });
      const { "Idempotency-Key": key } = creationHeaders(session);
      return parseData(
        C.StockAttachmentSchema,
        await browserApi.POST("/api/v1/stock/attachments", {
          params: { query: params, header: { ...header, "Content-Type": type } as never },
          // O corpo vai como os próprios bytes do arquivo.
          body: file as never,
          bodySerializer: (body: unknown) => body as Blob,
          // A chave entra DEPOIS do middleware da intenção (que refaz a requisição com o corpo lido como texto e
          // estragaria os bytes): a repetição de rede é reconhecida na API pela chave e pelo resumo do conteúdo.
          middleware: [
            {
              onRequest({ request }) {
                request.headers.set("Idempotency-Key", key);
                return request;
              },
            },
          ],
        }),
      );
    },
    downloadAttachment: async (id) => {
      const result = await browserApi.GET("/api/v1/stock/attachments/{id}/file", { params: byId(id), parseAs: "blob" });
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      return { blob: result.data, fileName: attachmentFileName(result.response.headers.get("content-disposition")) };
    },
    alertRules: async () =>
      parseData(C.StockAlertRuleListSchema, await browserApi.GET("/api/v1/stock/alert-rules", { params: { header } })),
    updateAlertRule: async (kind, input) =>
      parseData(
        C.StockAlertRuleSchema,
        await browserApi.PUT("/api/v1/stock/alert-rules/{kind}", {
          params: { path: { kind: C.StockAlertKindSchema.parse(kind) }, header },
          body: parseInput(C.StockAlertRuleUpdateSchema, input),
        }),
      ),
    routines: async () =>
      parseData(C.StockRoutineListSchema, await browserApi.GET("/api/v1/stock/routines", { params: { header } })),
    routineRuns: async (query) =>
      parseData(
        C.StockRoutineRunPageSchema,
        await browserApi.GET("/api/v1/stock/routines/runs", {
          params: { query: queryOf(C.StockRoutineRunListQuerySchema, query), header },
        }),
      ),
    runRoutine: async (routine) =>
      parseData(
        C.StockRoutineRunSchema,
        await browserApi.POST("/api/v1/stock/routines/{routine}/run", {
          params: { path: { routine: C.StockRoutineSchema.parse(routine) }, header },
        }),
      ),
    dailySummary: async (query) =>
      parseData(
        C.StockDailySummarySchema,
        await browserApi.GET("/api/v1/stock/daily-summary", {
          params: { query: queryOf(C.StockDailySummaryQuerySchema, query), header },
        }),
      ),
    scheduledReports: async (query) =>
      parseData(
        C.StockScheduledReportPageSchema,
        await browserApi.GET("/api/v1/stock/scheduled-reports", {
          params: { query: queryOf(C.StockScheduledReportListQuerySchema, query), header },
        }),
      ),
    scheduledReport: async (id) =>
      parseData(
        C.StockScheduledReportSchema,
        await browserApi.GET("/api/v1/stock/scheduled-reports/{id}", { params: byId(id) }),
      ),
    exportScheduledReport: async (id) => {
      const result = await browserApi.GET("/api/v1/stock/scheduled-reports/{id}/export", {
        params: byId(id),
        parseAs: "blob",
      });
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      return { blob: result.data, fileName: attachmentFileName(result.response.headers.get("content-disposition")) };
    },
    auditMovements: async (query) =>
      parseData(
        C.StockAuditMovementPageSchema,
        await browserApi.GET("/api/v1/stock/audit/movements", {
          params: { query: queryOf(C.StockAuditMovementQuerySchema, query), header },
        }),
      ),
    exportAuditMovements: async (query) => {
      const result = await browserApi.GET("/api/v1/stock/audit/movements/export", {
        params: { query: queryOf(C.StockAuditMovementQuerySchema, query), header },
        parseAs: "blob",
      });
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      return { blob: result.data, fileName: attachmentFileName(result.response.headers.get("content-disposition")) };
    },
    insights: async (query) =>
      parseData(
        C.StockInsightsSchema,
        await browserApi.GET("/api/v1/stock/insights", {
          params: { query: queryOf(C.StockInsightsQuerySchema, query), header },
        }),
      ),
    assistantAnswer: async (question, query) =>
      parseData(
        C.StockAssistantAnswerSchema,
        await browserApi.GET("/api/v1/stock/assistant/{question}", {
          params: {
            path: { question: C.StockAssistantQuestionSchema.parse(question) },
            query: queryOf(C.StockAssistantQuerySchema, query),
            header,
          },
        }),
      ),
  };
}

// ---------------------------------------------------------------- arquivos da gestão sanitária (ADR-0045, etapa 4)

const ATTACHMENT_RULE = "Envie um PDF ou uma imagem (JPG, PNG ou WebP) de até 5 MB.";

/** O tipo aceito do arquivo (pelo tipo do navegador) e o tamanho entre 1 byte e 5 MB; nulo = não aceito. */
function stockAttachmentType(file: File): C.StockAttachmentType | null {
  if (!(C.STOCK_ATTACHMENT_TYPES as readonly string[]).includes(file.type)) return null;
  if (file.size < 1 || file.size > C.STOCK_ATTACHMENT_MAX_BYTES) return null;
  return file.type as C.StockAttachmentType;
}

/** O nome sem o caminho, até 120 caracteres (guardando a extensão). */
function attachmentName(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? "").trim() || "arquivo";
  if (base.length <= 120) return base;
  const dot = base.lastIndexOf(".");
  const extension = dot > 0 && base.length - dot <= 10 ? base.slice(dot) : "";
  return base.slice(0, 120 - extension.length) + extension;
}

/** O nome do arquivo baixado: `filename*` (UTF-8) quando houver, senão `filename`. */
function attachmentFileName(disposition: string | null): string {
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition ?? "")?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      // Codificação inválida: fica o nome simples.
    }
  }
  return /filename="([^"]+)"/i.exec(disposition ?? "")?.[1] ?? "arquivo";
}

// ---------------------------------------------------------------- leitura da DANFE (ADR-0037, etapa 2)

export {
  RECEIPT_DOCUMENT_ACCEPT,
  RECEIPT_NOTE_ACCEPT,
  receiptDocumentFileProblem,
  receiptDocumentFileType,
  receiptNoteFileKind,
  receiptNoteFileProblem,
} from "./receipt-files";

/** O aviso de campo quando a emissão lida não cai no mês da chave (o mesmo texto da API). */
const ISSUED_ON_MISMATCH = "A data de emissão lida não confere com a chave de acesso: digite-a.";

/**
 * Põe no rascunho a chave lida na tela (o código de barras da foto), já conferida por `readNfeAccessKey`. A chave vale
 * mais: o número, a série e o emitente vêm dela (com o aviso `nfe_fields_from_key` quando os lidos eram outros), a
 * emissão fora do mês da chave volta vazia e os avisos de chave ausente saem.
 */
export function withAccessKey(draft: C.StockReceiptDocumentDraft, key: C.NfeKeyOk): C.StockReceiptDocumentDraft {
  const { nfe } = draft;
  if (nfe.accessKey === key.key) return draft;
  const number = Number(key.number);
  const series = Number(key.series);
  const warnings = new Set<C.DocumentReadingWarning>(
    draft.reading.warnings.filter((w) => w !== "nfe_key_missing" && w !== "not_an_invoice" && w !== "nothing_found"),
  );
  const read = nfe.number !== 0;
  if (
    (read && (nfe.number !== number || nfe.series !== series)) ||
    (nfe.issuerCnpj && nfe.issuerCnpj !== key.issuerCnpj)
  )
    warnings.add("nfe_fields_from_key");
  const notes = nfe.warnings.filter((n) => n !== ISSUED_ON_MISMATCH);
  let issuedOn = nfe.issuedOn;
  if (issuedOn && issuedOn.slice(0, 7) !== key.yearMonth) {
    issuedOn = "";
    notes.push(ISSUED_ON_MISMATCH);
  }
  return {
    ...draft,
    reading: { ...draft.reading, kind: "nfe", warnings: C.DOCUMENT_READING_WARNINGS.filter((w) => warnings.has(w)) },
    nfe: {
      ...nfe,
      accessKey: key.key,
      number,
      series,
      issuerCnpj: key.issuerCnpj,
      issuerName: nfe.issuerCnpj === key.issuerCnpj ? nfe.issuerName : "",
      issuedOn,
      warnings: notes,
    },
  };
}

/** Os avisos da leitura para a tela: os gerais (rótulos do contrato) e os de cada campo, em pt-BR. */
export function receiptDocumentMessages(draft: C.StockReceiptDocumentDraft): string[] {
  return [...draft.reading.warnings.map((w) => C.DOCUMENT_READING_WARNING_LABELS[w]), ...draft.nfe.warnings];
}

interface DetectedBarcode {
  readonly rawValue: string;
}
interface BarcodeDetectorLike {
  detect(image: ImageBitmapSource): Promise<readonly DetectedBarcode[]>;
}
type BarcodeDetectorConstructor = (new (options: { formats: string[] }) => BarcodeDetectorLike) & {
  getSupportedFormats?: () => Promise<string[]>;
};

/** O navegador tem o leitor de códigos (`BarcodeDetector`) para ler a foto. */
export function barcodePhotoReaderAvailable(): boolean {
  return typeof globalThis !== "undefined" && "BarcodeDetector" in globalThis && "createImageBitmap" in globalThis;
}

/** Os códigos que um frasco ou uma caixa de vacina trazem (GS1 DataMatrix, QR do Digital Link, EAN, GS1-128). */
const PRODUCT_CODE_FORMATS = ["data_matrix", "qr_code", "ean_13", "ean_8", "upc_a", "code_128"];

/**
 * (0.51.0, ADR-0045 etapa 2) Lê os códigos da FOTO do frasco ou da caixa e devolve o texto de cada um (sem repetir), na
 * ordem em que o navegador achou. A câmera ao vivo fica bloqueada pela política do site (`Permissions-Policy:
 * camera=()`): no celular, o `<input type="file" accept="image/*" capture="environment">` abre a câmera do sistema e a
 * foto chega aqui. Nunca lança: sem leitor, sem código ou com erro, devolve a lista vazia (a pessoa digita ou usa o
 * leitor USB/Bluetooth). Passe cada texto por `C.parseGs1` e, para conferir com o estoque, por `stock.scan`.
 */
export async function detectProductCodes(file: Blob): Promise<string[]> {
  if (!barcodePhotoReaderAvailable()) return [];
  try {
    const Detector = (globalThis as unknown as { BarcodeDetector: BarcodeDetectorConstructor }).BarcodeDetector;
    const supported = Detector.getSupportedFormats ? await Detector.getSupportedFormats() : PRODUCT_CODE_FORMATS;
    const formats = PRODUCT_CODE_FORMATS.filter((f) => supported.includes(f));
    if (!formats.length) return [];
    const bitmap = await createImageBitmap(file);
    try {
      const values = (await new Detector({ formats }).detect(bitmap)).map((b) => b.rawValue).filter(Boolean);
      return [...new Set(values)];
    } finally {
      bitmap.close();
    }
  } catch {
    return [];
  }
}

/**
 * Procura na foto o código de barras da DANFE (Code 128, com os 44 números da chave) e devolve a chave que passa pelo
 * dígito verificador, ou nulo (sem leitor no navegador, sem código ou código errado). Nunca lança: a leitura pela API
 * continua de qualquer forma.
 */
export async function detectAccessKey(file: Blob): Promise<C.NfeKeyOk | null> {
  if (typeof globalThis === "undefined" || !("BarcodeDetector" in globalThis) || !("createImageBitmap" in globalThis))
    return null;
  try {
    const Detector = (globalThis as unknown as { BarcodeDetector: BarcodeDetectorConstructor }).BarcodeDetector;
    const bitmap = await createImageBitmap(file);
    try {
      for (const { rawValue } of await new Detector({ formats: ["code_128"] }).detect(bitmap)) {
        const key = C.readNfeAccessKey(rawValue);
        if (key.ok && key.model === "55") return key;
      }
      return null;
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}
