// API fictícia de caixa em memória — PONTO DE PARTIDA da T-0012 (o Codex substitui este arquivo pela
// implementação completa, com as regras da Etapa 4a; ver o prompt da tarefa).
// Enquanto isso, toda operação responde `internal_error`.
import type * as C from "@sl/contracts";
import type { CashData } from "@/features/cash/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";

const notImplemented = (): Promise<never> => Promise.reject(new ProblemError(problemFromCode("internal_error")));

export function createCashMock(session: C.SessionContext): CashData {
  void session;
  return {
    options: notImplemented,
    current: notImplemented,
    open: notImplemented,
    withdraw: notImplemented,
    supply: notImplemented,
    expense: notImplemented,
    submit: notImplemented,
    sessions: notImplemented,
    session: notImplemented,
    report: notImplemented,
    reviewOpening: notImplemented,
    confirm: notImplemented,
    recount: notImplemented,
    forceClose: notImplemented,
    transfers: notImplemented,
    receiveTransfer: notImplemented,
  };
}
