// API fictícia de estoque em memória — PONTO DE PARTIDA da T-0009 (o Codex substitui este arquivo pela
// implementação completa, com as regras do M04 2.4; ver o prompt da tarefa).
// Enquanto isso, toda operação responde `internal_error`.
import type * as C from "@sl/contracts";
import type { StockData } from "@/features/stock/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";

const notImplemented = (): Promise<never> => Promise.reject(new ProblemError(problemFromCode("internal_error")));

export function createStockMock(session: C.SessionContext): StockData {
  void session;
  return {
    summary: notImplemented,
    balances: notImplemented,
    networkSummary: notImplemented,
    movements: notImplemented,
    alerts: notImplemented,
    receipts: notImplemented,
    receipt: notImplemented,
    receiptOptions: notImplemented,
    createReceipt: notImplemented,
    requestReversal: notImplemented,
    requestReturn: notImplemented,
    requestOpening: notImplemented,
    requestExpiryCorrection: notImplemented,
    requests: notImplemented,
    approveRequest: notImplemented,
    rejectRequest: notImplemented,
    recordLoss: notImplemented,
    blocks: notImplemented,
    createBlock: notImplemented,
    releaseBlock: notImplemented,
    recalls: notImplemented,
    createRecall: notImplemented,
    endRecall: notImplemented,
    inventories: notImplemented,
    inventory: notImplemented,
    openInventory: notImplemented,
    saveCounts: notImplemented,
    submitInventory: notImplemented,
    approveInventory: notImplemented,
    cancelInventory: notImplemented,
    minimums: notImplemented,
    updateMinimums: notImplemented,
  };
}
