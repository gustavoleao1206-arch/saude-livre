// Referência: M10c, ADR-0030.
//
// Fachada de dados do ACERTO ENTRE CNPJs da rede: a chave da rede (desligada por padrão) e a taxa por dose, o extrato
// do razão do acerto (o repasse da dose aplicada em outro CNPJ e o custo da transferência entre CNPJs), a prévia do mês,
// o fechamento mensal (um título a pagar no CNPJ devedor e um a receber no credor) e o estorno do fechamento. Nenhuma
// resposta traz pessoa. Erros chegam como `ProblemError` (`intercompany.*`, `resource.version_conflict`, …).
//
// Permissões, todas de REDE (`session.networkPermissions`): ler `finance.read` (a configuração também com
// `admin.settings.manage`); ligar ou desligar a chave `admin.settings.manage` (Administrador); mudar a taxa
// `finance.settings.manage` (Financeiro); fechar o mês `finance.intercompany.close`; estornar o fechamento
// `finance.approve`, nunca quem fechou (`closing.can.reverse`).
//
// Pela API real, com o cliente do navegador e o `X-Unit-Id` da unidade ativa (as rotas são de rede, mas o cabeçalho é o
// de sempre) e `Idempotency-Key` nova no fechamento e no estorno. Nos testes de componente, troque esta fachada no
// próprio arquivo: `vi.mock("@/features/finance/intercompany-data", …)`.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface IntercompanyData {
  /** `GET /finance/intercompany/settings`: a chave da rede, a taxa por dose e a versão (0 sem gravação). */
  settings(): Promise<C.IntercompanySettings>;
  /** `PATCH /finance/intercompany/settings` (com `version`): a chave (Administrador) ou a taxa (Financeiro). */
  updateSettings(input: C.IntercompanySettingsUpdate): Promise<C.IntercompanySettings>;
  /** `GET /finance/intercompany/entries` (cursor): o extrato, da linha mais recente à mais antiga. */
  entries(query: C.IntercompanyEntryListQuery): Promise<C.IntercompanyEntryPage>;
  /** `GET /finance/intercompany/balances?competence=AAAA-MM`: a prévia do fechamento, por par de CNPJs. */
  balance(competence: string): Promise<C.IntercompanyBalance>;
  /** (0.86.0, ADR-0064) `GET /finance/intercompany/position`: quem deve a quem hoje, por par de CNPJs. */
  position(): Promise<C.IntercompanyPosition>;
  /** `GET /finance/intercompany/closings` (cursor): os fechamentos, do mais recente ao mais antigo. */
  closings(query: C.IntercompanyClosingListQuery): Promise<C.IntercompanyClosingPage>;
  /** `GET /finance/intercompany/closings/:id`: o fechamento, com os pares e os títulos. */
  closing(id: string): Promise<C.IntercompanyClosing>;
  /** `POST /finance/intercompany/closings` (`Idempotency-Key`): fecha o mês já encerrado. */
  close(input: C.IntercompanyClosingCreate): Promise<C.IntercompanyClosing>;
  /** `POST /finance/intercompany/closings/:id/reverse` (`Idempotency-Key`): estorna o fechamento sem baixa. */
  reverse(id: string, input: C.IntercompanyClosingReverse): Promise<C.IntercompanyClosing>;
  /**
   * (0.86.0, ADR-0064) `POST /finance/intercompany/closings/:id/settlements` (`finance.write` de rede; `Idempotency-Key`):
   * paga na conta do devedor e recebe na do credor, inteiro ou em parte.
   */
  settle(id: string, input: C.IntercompanySettlementRequest): Promise<C.IntercompanyClosing>;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createIntercompanyData(session: C.SessionContext): IntercompanyData {
  const header = unitHeaders(session);
  return {
    settings: async () =>
      parseData(
        C.IntercompanySettingsSchema,
        await browserApi.GET("/api/v1/finance/intercompany/settings", { params: { header } }),
      ),
    updateSettings: async (input) =>
      parseData(
        C.IntercompanySettingsSchema,
        await browserApi.PATCH("/api/v1/finance/intercompany/settings", {
          params: { header },
          body: parseInput(C.IntercompanySettingsUpdateSchema, input),
        }),
      ),
    entries: async (query) =>
      parseData(
        C.IntercompanyEntryPageSchema,
        await browserApi.GET("/api/v1/finance/intercompany/entries", {
          params: { query: queryOf(C.IntercompanyEntryListQuerySchema, query), header },
        }),
      ),
    balance: async (competence) =>
      parseData(
        C.IntercompanyBalanceSchema,
        await browserApi.GET("/api/v1/finance/intercompany/balances", {
          params: { query: queryOf(C.IntercompanyBalanceQuerySchema, { competence }), header },
        }),
      ),
    position: async () =>
      parseData(
        C.IntercompanyPositionSchema,
        await browserApi.GET("/api/v1/finance/intercompany/position", { params: { header } }),
      ),
    closings: async (query) =>
      parseData(
        C.IntercompanyClosingPageSchema,
        await browserApi.GET("/api/v1/finance/intercompany/closings", {
          params: { query: queryOf(C.IntercompanyClosingListQuerySchema, query), header },
        }),
      ),
    closing: async (id) =>
      parseData(
        C.IntercompanyClosingSchema,
        await browserApi.GET("/api/v1/finance/intercompany/closings/{id}", {
          params: { path: { id: pathId(id) }, header },
        }),
      ),
    close: async (input) =>
      parseData(
        C.IntercompanyClosingSchema,
        await browserApi.POST("/api/v1/finance/intercompany/closings", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.IntercompanyClosingCreateSchema, input),
        }),
      ),
    reverse: async (id, input) =>
      parseData(
        C.IntercompanyClosingSchema,
        await browserApi.POST("/api/v1/finance/intercompany/closings/{id}/reverse", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.IntercompanyClosingReverseSchema, input),
        }),
      ),
    settle: async (id, input) =>
      parseData(
        C.IntercompanyClosingSchema,
        await browserApi.POST("/api/v1/finance/intercompany/closings/{id}/settlements", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.IntercompanySettlementRequestSchema, input),
        }),
      ),
  };
}
