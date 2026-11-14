// API fictícia de configuração do financeiro em memória — PONTO DE PARTIDA da T-0012 (o Codex substitui este arquivo pela
// implementação completa, com as regras da Etapa 4a; ver o prompt da tarefa).
// Enquanto isso, toda operação responde `internal_error`.
import type * as C from "@sl/contracts";
import type { FinanceData } from "@/features/finance/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";

const notImplemented = (): Promise<never> => Promise.reject(new ProblemError(problemFromCode("internal_error")));

export function createFinanceMock(session: C.SessionContext): FinanceData {
  void session;
  return {
    accounts: notImplemented,
    account: notImplemented,
    createAccount: notImplemented,
    updateAccount: notImplemented,
    deactivateAccount: notImplemented,
    reactivateAccount: notImplemented,
    openings: notImplemented,
    requestOpening: notImplemented,
    approveOpening: notImplemented,
    rejectOpening: notImplemented,
    unitSettings: notImplemented,
    updateUnitSettings: notImplemented,
    acquirers: notImplemented,
    createAcquirer: notImplemented,
    updateAcquirer: notImplemented,
    deactivateAcquirer: notImplemented,
    reactivateAcquirer: notImplemented,
    createFeeRule: notImplemented,
    categories: notImplemented,
    createCategory: notImplemented,
    updateCategory: notImplemented,
    deactivateCategory: notImplemented,
    reactivateCategory: notImplemented,
  };
}
