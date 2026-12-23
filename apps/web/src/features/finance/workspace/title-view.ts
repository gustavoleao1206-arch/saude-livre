import * as C from "@sl/contracts";
import type { Tone } from "./ui";
import { shortDate } from "./ui";

/** Quantos dias faltam (positivo) ou passaram (negativo). */
export const daysUntil = (dueOn: string, today: string) =>
  Math.round((Date.parse(`${dueOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);

const settled = (t: C.FinanceTitleListItem) => ["settled", "cancelled"].includes(t.status);

/** A distância até o vencimento, em palavras; nada em conta encerrada. */
export function dueText(t: C.FinanceTitleListItem, today: string): { text: string; tone: Tone } | null {
  if (settled(t)) return null;
  if (!t.dueOn)
    return t.origin === "acquirer_debit"
      ? { text: "descontado no repasse", tone: "neutral" }
      : { text: "falta a data", tone: "warning" };
  const days = daysUntil(t.dueOn, today);
  if (days < 0) return { text: days === -1 ? "venceu ontem" : `há ${-days} dias`, tone: "danger" };
  if (days === 0) return { text: "hoje", tone: "warning" };
  return { text: days === 1 ? "amanhã" : `em ${days} dias`, tone: "neutral" };
}
export const dueLabel = (t: C.FinanceTitleListItem) => (t.dueOn ? shortDate(t.dueOn) : "Sem vencimento");

/** Uma situação só, a que diz o que falta fazer. */
export function situation(t: C.FinanceTitleListItem): { text: string; tone: Tone } {
  const payable = t.direction === "payable";
  if (t.status === "cancelled") return { text: "Cancelada", tone: "neutral" };
  if (t.status === "settled")
    return t.flags.includes("paid_upfront") && !t.postReviewed
      ? { text: "Paga, a conferir", tone: "warning" }
      : { text: payable ? "Paga" : "Recebida", tone: "success" };
  if (t.status === "to_review") return { text: "A conferir", tone: "warning" };
  if (t.approvalRequired) return { text: "A aprovar", tone: "warning" };
  if (t.overdue) return { text: "Vencida", tone: "danger" };
  if (t.status === "partially_settled") return { text: payable ? "Paga em parte" : "Recebida em parte", tone: "info" };
  if (t.status === "approved") return { text: "Aprovada", tone: "info" };
  return { text: "Em aberto", tone: "neutral" };
}
/** (ADR-0071) A mesma situação, da compra inteira. */
export function situationOf(o: C.FinanceObligationSummary): { text: string; tone: Tone } {
  if (o.status === "cancelled") return { text: "Cancelada", tone: "neutral" };
  if (o.status === "settled") return { text: "Paga", tone: "success" };
  if (o.status === "to_review") return { text: "A conferir", tone: "warning" };
  if (o.approvalRequired) return { text: "A aprovar", tone: "warning" };
  if (o.status === "partially_settled") return { text: "Paga em parte", tone: "info" };
  if (o.status === "approved") return { text: "Aprovada", tone: "info" };
  return { text: "Em aberto", tone: "neutral" };
}
/** Uma ou várias contas do mesmo dono podem ser baixadas juntas; a API confere de novo. */
export const selectable = (t: C.FinanceTitleListItem, canWrite: boolean) =>
  canWrite && !t.approvalRequired && ["open", "approved", "partially_settled"].includes(t.status);
export const sumOpen = (titles: readonly C.FinanceTitleListItem[]) =>
  C.centsToMoney(
    titles.reduce((n, t) => n + C.moneyToCents(t.openAmount) * (t.origin === "acquirer_debit" ? -1n : 1n), 0n),
  );
/** O que identifica a conta, sem repetir o fornecedor nem o que a descrição já diz ("venda nº 3", "Venda 3", "parcela 1/3"). */
export function identity(t: C.FinanceTitleListItem, network: boolean): string {
  const said = (pattern: string) => new RegExp(pattern, "i").test(t.description);
  return [
    t.documentNumber && `Doc. ${t.documentNumber}`,
    t.installments > 1 &&
      !said("parcela") &&
      !said(`(?<!\\d)${t.installment}/${t.installments}(?!\\d)`) &&
      `parcela ${t.installment} de ${t.installments}`,
    t.saleNumber && !said(`venda (nº )?${t.saleNumber}(?!\\d)`) && `venda nº ${t.saleNumber}`,
    network && t.unitName,
  ]
    .filter(Boolean)
    .join(" · ");
}
