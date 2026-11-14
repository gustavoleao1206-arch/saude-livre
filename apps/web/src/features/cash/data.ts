// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (Etapa 4a, M05 3.5). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados do CAIXA da unidade (2.4.7 e rotas da seção 4.3 de
// `.ai/architecture/M05-M06-vendas-financeiro.md`). Erros chegam como `ProblemError` (`cash.*`, …).
//
// Permissões (2.3): operar a própria sessão `sales.cash.operate`; conferir, recontar, fechar à força e
// confirmar a sangria no cofre `sales.approve` (outra pessoa, nunca quem operou a sessão).
//
// CONTAGEM CEGA (S1): o operador nunca vê o esperado da sessão aberta — nem pelo saldo do caixa, nem
// pelo relatório, nem pelo resumo de vendas por forma. `current()` devolve `CashSessionMine`, sem esses
// campos; `sessions()`, `session()` e `report()` são só para quem confere.
//
// T-0012: esta fachada delega à API fictícia em memória `@/mocks/commerce/cash` (o Codex implementa).
// Na integração (C-15a), o Claude troca pela API real.
import type * as C from "@sl/contracts";
import { createCashMock } from "@/mocks/commerce/cash";

export interface CashData {
  /**
   * `GET /cash/options?unitId=` (`sales.write` ou `sales.cash.operate`): o que o balcão precisa sem ler o
   * financeiro — caixas da unidade (sem saldo), maquininhas, categorias de despesa e o limite da despesa.
   */
  options(query: C.CashOptionsQuery): Promise<C.CashOptions>;
  /** `GET /cash/sessions/current?unitId=`: a minha sessão não fechada, sem o esperado. */
  current(query: C.CashSessionCurrentQuery): Promise<C.CashSessionCurrent>;
  /** `POST /cash/sessions`: abre com o valor contado; diferente do saldo → revisão da abertura. */
  open(input: C.CashSessionOpenRequest): Promise<C.CashSessionMine>;
  /** `POST /cash/sessions/:id/withdrawals`: sangria para o cofre (fica a receber até outra pessoa confirmar). */
  withdraw(sessionId: string, input: C.CashTransferCreateRequest): Promise<C.CashSessionMine>;
  /** `POST /cash/sessions/:id/supplies`: suprimento do cofre. */
  supply(sessionId: string, input: C.CashTransferCreateRequest): Promise<C.CashSessionMine>;
  /** `POST /cash/sessions/:id/expenses`: despesa paga pelo caixa (até o limite da unidade). */
  expense(sessionId: string, input: C.CashExpenseCreateRequest): Promise<C.CashSessionMine>;
  /** `POST /cash/sessions/:id/submit`: fechamento cego (fecha sozinho dentro da tolerância). */
  submit(sessionId: string, input: C.CashSessionSubmitRequest): Promise<C.CashSessionMine>;

  // --- Quem confere (`sales.approve`) ---
  /** `GET /cash/sessions` (cursor). */
  sessions(query: C.CashSessionListQuery): Promise<C.CashSessionPage>;
  /** `GET /cash/sessions/:id`. */
  session(id: string): Promise<C.CashSession>;
  /** `GET /cash/sessions/:id/report`: totais por forma, sangrias, suprimentos, despesas e diferença. */
  report(id: string): Promise<C.CashSessionReport>;
  /** `POST /cash/sessions/:id/opening-review`: reconta a abertura com diferença e abre a sessão. */
  reviewOpening(id: string, input: C.CashOpeningReviewRequest): Promise<C.CashSession>;
  /** `POST /cash/sessions/:id/confirm`: confere o fechamento submetido (justificativa). */
  confirm(id: string, input: C.CashSessionDecisionRequest): Promise<C.CashSession>;
  /** `POST /cash/sessions/:id/recount`: devolve ao operador só para contar de novo. */
  recount(id: string, input: C.CashSessionDecisionRequest): Promise<C.CashSession>;
  /** `POST /cash/sessions/:id/force-close`: fecha a sessão de quem saiu sem fechar, contando o caixa. */
  forceClose(id: string, input: C.CashSessionForceCloseRequest): Promise<C.CashSession>;
  /** `GET /cash/transfers` (cursor): sangrias a receber no cofre. */
  transfers(query: C.CashTransferListQuery): Promise<C.CashTransferPage>;
  /** `POST /cash/transfers/:id/receive`: confirma o valor que chegou no cofre (outra pessoa). */
  receiveTransfer(id: string, input: C.CashTransferReceiveRequest): Promise<C.CashTransfer>;
}

export function createCashData(session: C.SessionContext): CashData {
  return createCashMock(session);
}
