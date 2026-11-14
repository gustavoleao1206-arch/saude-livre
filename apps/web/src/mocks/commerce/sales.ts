// API fictícia de vendas em memória — PONTO DE PARTIDA da T-0012 (o Codex substitui este arquivo pela
// implementação completa, com as regras da Etapa 4a; ver o prompt da tarefa).
// Enquanto isso, toda operação responde `internal_error`.
import type * as C from "@sl/contracts";
import type { SalesData } from "@/features/sales/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";

const notImplemented = (): Promise<never> => Promise.reject(new ProblemError(problemFromCode("internal_error")));

export function createSalesMock(session: C.SessionContext): SalesData {
  void session;
  return {
    services: notImplemented,
    service: notImplemented,
    createService: notImplemented,
    updateService: notImplemented,
    deactivateService: notImplemented,
    reactivateService: notImplemented,
    currentPrices: notImplemented,
    priceHistory: notImplemented,
    createPrice: notImplemented,
    discountLimits: notImplemented,
    updateDiscountLimits: notImplemented,
    list: notImplemented,
    get: notImplemented,
    create: notImplemented,
    update: notImplemented,
    confirm: notImplemented,
    discard: notImplemented,
    cancel: notImplemented,
    pay: notImplemented,
    exchange: notImplemented,
    changeBeneficiary: notImplemented,
    createRequest: notImplemented,
    requests: notImplemented,
    approveRequest: notImplemented,
    rejectRequest: notImplemented,
    withdrawRequest: notImplemented,
    refunds: notImplemented,
    executeRefund: notImplemented,
    rerouteRefund: notImplemented,
    entitlements: notImplemented,
    printPaymentReceipt: notImplemented,
    printRefundReceipt: notImplemented,
    summary: notImplemented,
    alerts: notImplemented,
  };
}
