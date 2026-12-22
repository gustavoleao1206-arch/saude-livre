import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";
import { formatMoney } from "@/features/purchases/money";

export type Filters = Omit<C.SalesDeskRequest, "unitId" | "saleId">;
export async function searchDesk(
  session: C.SessionContext,
  query: Filters & { saleId?: string },
  signal?: AbortSignal,
) {
  return parseData(
    C.SalesDeskPageSchema,
    await browserApi.POST("/api/v1/sales-desk/query", {
      params: { header: unitHeaders(session) },
      signal,
      body: parseInput(C.SalesDeskRequestSchema, { ...query, unitId: session.activeUnitId }),
    }),
  );
}

type Row = C.SalesDeskRow;
export function paymentText(r: Row) {
  if (r.appointment) return C.APPOINTMENT_STATUS_LABELS[r.appointment];
  if (r.status && r.status !== "confirmed") return C.SALE_STATUS_LABELS[r.status];
  if (r.billing === "invoice") return "Fatura · " + (r.payment ? C.SALE_PAYMENT_STATUS_LABELS[r.payment] : "");
  return r.payment ? C.SALE_PAYMENT_STATUS_LABELS[r.payment] : "—";
}
export function applicationText(r: Row) {
  if (!r.doses) return r.appointment ? "Agendada" : r.status === "confirmed" ? "Não se aplica" : "—";
  return r.applied === r.doses
    ? "Aplicada"
    : r.waiting
      ? `${r.waiting} aguardando`
      : r.planned
        ? r.applied
          ? `${r.applied} de ${r.doses}`
          : "Futura"
        : "Ver doses";
}
const states: Record<string, string> = {
  amount_review: "Conferir nota",
  waiting: "Aguardando condição",
  disabled: "Desativada",
  queued: "Na fila",
  processing: "Emitindo",
  rejected: "Rejeitada",
  review: "A conferir",
  authorized: "Autorizada",
  cancelled: "Cancelada",
  homologation: "Homologação",
  simulated: "Simulado",
  pending: "Aguardando",
  error: "Com erro",
  confirmed: "Confirmado pela RNDS",
  skipped: "Dispensado",
};
export function integrationText(r: Row, key: "fiscal" | "rnds", session: C.SessionContext) {
  if (r.appointment) return key === "fiscal" ? "Aguardando condição" : "Aguardando aplicação";
  if (key === "rnds" && !r.doses && !r.rnds) return r.status === "confirmed" ? "Não se aplica" : "—";
  if (!session.permissions.includes(key === "rnds" ? "applications.read" : "fiscal.read")) return "Restrito";
  const value = r[key];
  if (!value) return key === "rnds" ? (r.planned ? "Aguardando aplicação" : "Ver sala") : "Aguardando condição";
  const text = key === "rnds" && value.state === "processing" ? "Enviando" : (states[value.state] ?? "A conferir");
  return (value.kind === "cancel" ? "Cancelamento · " : "") + text;
}
/** (ADR-0063) A próxima ação de cada linha no PDV: curta, e sempre no próprio atendimento quando é venda ou caixa. */
export function pdvAction(row: Row, s: C.SessionContext): { text: string; href?: string; pay?: boolean } {
  const base = primaryAction(row, s);
  const attendance = `/vendas/${row.id}?acao=receber`;
  if (row.appointment) return base.text === "Iniciar venda" ? { ...base, text: "Atender" } : base;
  if (row.status === "draft") return base.href ? { ...base, text: "Retomar" } : { text: "Abrir" };
  if (row.status === "awaiting_approval") return { text: "Revisar", href: "/vendas/" + row.id };
  if (row.status !== "confirmed") return { text: "Abrir", href: "/vendas/" + row.id };
  if (base.pay) return { ...base, href: attendance };
  if (row.waiting) return { text: "Encaminhar", href: attendance };
  if (row.fiscal?.attention || row.rnds?.attention)
    return base.href ? { ...base, text: "Revisar" } : { text: "Revisar" };
  if (base.text === "Ver fatura") return base;
  return { text: "Abrir", href: attendance };
}
export function primaryAction(row: Row, s: C.SessionContext) {
  const write = s.permissions.includes("sales.write");
  const pay = write && s.permissions.includes("sales.cash.operate");
  if (row.appointment)
    return write
      ? { text: "Iniciar venda", href: "/vendas/nova?agendamento=" + row.id }
      : { text: "Ver agenda", href: "/agendamentos/" + row.id };
  if (row.status === "draft" && write) return { text: "Continuar venda", href: `/vendas/${row.id}/editar` };
  if (row.status === "awaiting_approval") return { text: "Ver pedido" };
  if (row.status === "confirmed" && row.billing === "counter" && row.balance && C.moneyToCents(row.balance) > 0n && pay)
    return { text: "Receber " + formatMoney(row.balance), pay: true };
  if (row.waiting && s.permissions.includes("applications.write")) return { text: "Abrir sala" };
  if (row.fiscal?.attention && s.permissions.includes("fiscal.read"))
    return {
      text: row.fiscal.state === "rejected" ? "Ver rejeição" : "Ver pendência fiscal",
      href: row.fiscal.id ? "/fiscal/" + row.fiscal.id : undefined,
    };
  if (row.rnds?.attention && s.permissions.includes("applications.read"))
    return { text: "Ver envio", href: "/aplicacoes/envios" };
  if (row.billing === "invoice" && s.permissions.includes("finance.read"))
    return { text: "Ver fatura", href: "/vendas/" + row.id };
  return { text: row.waiting ? "Acompanhar sala" : "Ver detalhes" };
}
