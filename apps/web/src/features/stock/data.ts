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
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData, parseInput } from "@/lib/api/response";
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
  /** `POST /stock/receipts` → 201 (`Idempotency-Key`; uma transação com lotes, entradas e recusas). */
  createReceipt(input: C.StockReceiptCreateRequest): Promise<C.StockReceipt>;
  /**
   * `POST /stock/receipts/read-document` (`stock.receive` na unidade ativa; ADR-0037, etapa 2): lê a foto ou o PDF da
   * DANFE e devolve o RASCUNHO do recebimento, sem receber nada. Preencha o formulário com
   * `draftFields(draft.nfe, products)` e use `draft.productSuggestions` nos itens sem produto; mostre
   * `receiptDocumentMessages(draft)`. Na foto, a chave lida pelo código de barras no navegador vale mais
   * (`withAccessKey`). Erros: `document.file_invalid` (422, também antes da rede, com o motivo em `detail`),
   * `validation_failed` (a unidade ativa sem `stock.receive`), 413 (grande demais).
   */
  readReceiptDocument(file: File): Promise<C.StockReceiptDocumentDraft>;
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

  // --- Estoque mínimo (decisão 12), ideal e máximo (ADR-0045, 0.50.0) ---
  /** `GET /stock/minimums?unitId=` (com `idealDoses` e `maxDoses`, `null` = não definido). */
  minimums(query: C.StockSummaryQuery): Promise<C.StockMinimumList>;
  /**
   * `PUT /stock/minimums` (`stock.settings.manage`): substitui os mínimos da unidade. Ideal e máximo opcionais, com
   * mínimo ≤ ideal ≤ máximo (`validation_failed` em `minimums.N.idealDoses` ou `minimums.N.maxDoses`).
   */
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
    createReceipt: async (input) =>
      parseData(
        C.StockReceiptSchema,
        await browserApi.POST("/api/v1/stock/receipts", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.StockReceiptCreateRequestSchema, input),
        }),
      ),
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
