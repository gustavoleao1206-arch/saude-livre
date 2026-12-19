// Referência: M10a, ADR-0024.
//
// Fachada de dados da TRANSFERÊNCIA DE ESTOQUE entre unidades: pedido do destino, envio com a temperatura da caixa,
// recebimento com a contagem CEGA (quem recebe não vê `dosesSent`, que chega nulo) e a diferença resolvida por outra
// pessoa. Erros chegam como `ProblemError` (`stock.transfer_*`, `stock.lot_*`, `resource.version_conflict`, …).
//
// Permissões: ler `stock.read` na origem ou no destino; enviar, receber e cancelar o envio `stock.transfer` (Gerente e
// Aplicador); pedir, recusar e desistir do pedido `stock.transfer.request` (Gerente); resolver a diferença
// `stock.transfer.resolve` (Gerente, nunca quem enviou ou recebeu). `transfer.can` diz o que o usuário pode agora.
//
// Pela API real, com o cliente do navegador, o `X-Unit-Id` da unidade ATIVA (envie da origem e receba no destino com a
// unidade certa ativa) e `Idempotency-Key` nova no pedido, nos envios e no recebimento. Nos testes de componente,
// troque esta fachada no próprio arquivo: `vi.mock("@/features/stock/transfers-data", …)`.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface StockTransfersData {
  /** `GET /stock/transfers/units` (`stock.transfer` ou `stock.transfer.request`): unidades ativas da rede, com o CNPJ. */
  units(): Promise<C.StockTransferUnitOptionList>;
  /** `GET /stock/transfers` (cursor): as que saem ou chegam nas unidades do usuário; filtros por unidade e direção. */
  list(query: C.StockTransferListQuery): Promise<C.StockTransferPage>;
  /** `GET /stock/transfers/:id`. */
  get(id: string): Promise<C.StockTransfer>;
  /** `POST /stock/transfers/requests` (`Idempotency-Key`): o destino pede vacinas e quantidades à origem. */
  request(input: C.StockTransferRequestCreate): Promise<C.StockTransfer>;
  /** `POST /stock/transfers` (`Idempotency-Key`): a origem envia sem pedido. */
  dispatchDirect(input: C.StockTransferDispatchCreate): Promise<C.StockTransfer>;
  /** Aprovação separada na origem. */
  approve(id: string, input: C.StockTransferApprove): Promise<C.StockTransfer>;
  /** `POST /stock/transfers/:id/dispatch` (`Idempotency-Key`): a origem envia o pedido, podendo ajustar. */
  dispatch(id: string, input: C.StockTransferDispatch): Promise<C.StockTransfer>;
  /** `POST /stock/transfers/:id/reject`: a origem recusa o pedido, com o motivo. */
  reject(id: string, input: C.StockTransferReasonRequest): Promise<C.StockTransfer>;
  /** `POST /stock/transfers/:id/cancel`: o destino desiste do pedido, ou a origem cancela o envio (as doses voltam). */
  cancel(id: string, input: C.StockTransferReasonRequest): Promise<C.StockTransfer>;
  /** `POST /stock/transfers/:id/receive` (`Idempotency-Key`): a contagem de todos os lotes e a temperatura. */
  receive(id: string, input: C.StockTransferReceive): Promise<C.StockTransfer>;
  /** `POST /stock/transfers/:id/resolve`: o destino de cada lote com diferença (perda, encontrada, ficou na origem). */
  resolve(id: string, input: C.StockTransferResolve): Promise<C.StockTransfer>;
  /** `POST /stock/transfers/:id/fiscal-issues/:issueId/resolve` (`fiscal.write`; ADR-0054): como a nota foi ajustada. */
  resolveFiscalIssue(id: string, issueId: string, input: C.StockTransferFiscalIssueResolve): Promise<C.StockTransfer>;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createStockTransfersData(session: C.SessionContext): StockTransfersData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ path: { id: pathId(id) }, header });
  return {
    units: async () =>
      parseData(
        C.StockTransferUnitOptionListSchema,
        await browserApi.GET("/api/v1/stock/transfers/units", { params: { header } }),
      ),
    list: async (query) =>
      parseData(
        C.StockTransferPageSchema,
        await browserApi.GET("/api/v1/stock/transfers", {
          params: { query: queryOf(C.StockTransferListQuerySchema, query), header },
        }),
      ),
    get: async (id) =>
      parseData(
        C.StockTransferSchema,
        await browserApi.GET("/api/v1/stock/transfers/{id}", { params: { path: { id: pathId(id) }, header } }),
      ),
    request: async (input) =>
      parseData(
        C.StockTransferSchema,
        await browserApi.POST("/api/v1/stock/transfers/requests", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.StockTransferRequestCreateSchema, input),
        }),
      ),
    dispatchDirect: async (input) =>
      parseData(
        C.StockTransferSchema,
        await browserApi.POST("/api/v1/stock/transfers", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.StockTransferDispatchCreateSchema, input),
        }),
      ),
    approve: async (id, input) =>
      parseData(
        C.StockTransferSchema,
        await browserApi.POST("/api/v1/stock/transfers/{id}/approve", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.StockTransferApproveSchema, input),
        }),
      ),
    dispatch: async (id, input) =>
      parseData(
        C.StockTransferSchema,
        await browserApi.POST("/api/v1/stock/transfers/{id}/dispatch", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.StockTransferDispatchSchema, input),
        }),
      ),
    reject: async (id, input) =>
      parseData(
        C.StockTransferSchema,
        await browserApi.POST("/api/v1/stock/transfers/{id}/reject", {
          params: byId(id),
          body: parseInput(C.StockTransferReasonRequestSchema, input),
        }),
      ),
    cancel: async (id, input) =>
      parseData(
        C.StockTransferSchema,
        await browserApi.POST("/api/v1/stock/transfers/{id}/cancel", {
          params: byId(id),
          body: parseInput(C.StockTransferReasonRequestSchema, input),
        }),
      ),
    receive: async (id, input) =>
      parseData(
        C.StockTransferSchema,
        await browserApi.POST("/api/v1/stock/transfers/{id}/receive", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.StockTransferReceiveSchema, input),
        }),
      ),
    resolve: async (id, input) =>
      parseData(
        C.StockTransferSchema,
        await browserApi.POST("/api/v1/stock/transfers/{id}/resolve", {
          params: byId(id),
          body: parseInput(C.StockTransferResolveSchema, input),
        }),
      ),
    resolveFiscalIssue: async (id, issueId, input) =>
      parseData(
        C.StockTransferSchema,
        await browserApi.POST("/api/v1/stock/transfers/{id}/fiscal-issues/{issueId}/resolve", {
          params: { path: { id: pathId(id), issueId: pathId(issueId) }, header },
          body: parseInput(C.StockTransferFiscalIssueResolveSchema, input),
        }),
      ),
  };
}
