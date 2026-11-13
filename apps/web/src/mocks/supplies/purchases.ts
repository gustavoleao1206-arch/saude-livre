// API fictícia de pedidos de compra em memória — PONTO DE PARTIDA da T-0008 (o Codex substitui este arquivo pela
// implementação completa, com as regras do M03/M04 2.4; ver o prompt da tarefa).
// Enquanto isso, toda operação responde `internal_error`.
import type * as C from "@sl/contracts";
import type { PurchasesData } from "@/features/purchases/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";

const notImplemented = (): Promise<never> => Promise.reject(new ProblemError(problemFromCode("internal_error")));

export function createPurchasesMock(session: C.SessionContext): PurchasesData {
  void session;
  return {
    list: notImplemented,
    get: notImplemented,
    create: notImplemented,
    update: notImplemented,
    submit: notImplemented,
    approve: notImplemented,
    reject: notImplemented,
    send: notImplemented,
    cancel: notImplemented,
    close: notImplemented,
    approvalLimits: notImplemented,
    updateApprovalLimits: notImplemented,
  };
}
