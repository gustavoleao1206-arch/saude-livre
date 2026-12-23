import * as C from "@sl/contracts";
import { formatMoney } from "@/features/purchases/money";
import { plural, shortDate, type Tone } from "../workspace/ui";

const NOTE_ORIGINS: readonly C.FinanceTitleOrigin[] = ["stock_receipt", "received_note"];
/** Como a pessoa chama a conta: "NF 4521", "documento 88" ou "conta de Fornecedor". */
export function obligationName(o: Pick<C.FinanceObligationSummary, "documentNumber" | "origin" | "counterparty">) {
  if (!o.documentNumber) return `conta de ${o.counterparty.name}`;
  if (/^nf/i.test(o.documentNumber)) return o.documentNumber;
  return `${NOTE_ORIGINS.includes(o.origin) ? "NF" : "documento"} ${o.documentNumber}`;
}
/** "à NF 4521", "ao documento 88". */
export const toObligation = (o: Parameters<typeof obligationName>[0]) => {
  const name = obligationName(o);
  return `${name.startsWith("documento") ? "ao" : "à"} ${name}`;
};
export const boletos = (n: number) => plural(n, "boleto", "boletos");
export const parcels = (n: number) => plural(n, "parcela", "parcelas");
export const brl = formatMoney;
/** O rótulo no meio da frase, sem estragar a sigla: "CNPJ do fornecedor", "número da parcela". */
export const inline = (label: string) =>
  /^\p{Lu}{2}/u.test(label) ? label : label.charAt(0).toLocaleLowerCase("pt-BR") + label.slice(1);

/** O fim da linha digitável: o bastante para reconhecer o papel, sem mostrar o código inteiro. */
export const codeEnd = (code: string | null) => (code ? code.replace(/\D/g, "").slice(-6) : null);

/** O que falta neste boleto, em poucas palavras. */
export function rowStatus(row: C.BoletoDraftRow, assigned: boolean): { text: string; tone: Tone } {
  if (row.state === "excluded") return { text: C.BOLETO_ROW_STATE_LABELS.excluded, tone: "neutral" };
  if (row.state === "linked") return { text: C.BOLETO_ROW_STATE_LABELS.linked, tone: "info" };
  const open = row.issues.filter((i) => i.level === "block" || (i.level === "confirm" && !i.acknowledged));
  const has = (...codes: C.BoletoIssueCode[]) => open.some((i) => codes.includes(i.code));
  if (has("linked_elsewhere")) return { text: "Está em outra conta", tone: "danger" };
  if (has("code_repeated")) return { text: "Repetido", tone: "warning" };
  if (has("code_invalid", "code_missing")) return { text: "Falta conferir o código", tone: "warning" };
  if (has("due_missing", "due_conflict", "due_ambiguous"))
    return { text: "Falta conferir o vencimento", tone: "warning" };
  if (has("amount_missing", "amount_conflict", "amount_invalid"))
    return { text: "Falta conferir o valor", tone: "warning" };
  if (open.length > 0) return { text: "Falta conferir", tone: "warning" };
  if (!assigned) return { text: "Falta escolher a nota", tone: "warning" };
  return { text: C.BOLETO_ROW_STATE_LABELS.ready, tone: "success" };
}

/** O vencimento e a situação da compra numa linha. */
export function obligationDue(o: C.FinanceObligationSummary): string {
  if (!o.firstDueOn) return "sem vencimento";
  if (!o.lastDueOn || o.firstDueOn === o.lastDueOn) return `vence em ${shortDate(o.firstDueOn)}`;
  return `vence de ${shortDate(o.firstDueOn)} a ${shortDate(o.lastDueOn)}`;
}
export const APPROVAL_TEXT: Record<C.BoletoApprovalOutcome, string> = {
  review: "A conferir, como antes",
  pending: "A aprovar por outra pessoa",
  kept: "Aprovada, como antes",
};
/** Quem muda o valor das parcelas não aprova nenhuma delas (ADR-0071): avisar antes evita ficar sem quem aprove. */
export const SPLITTER_CANNOT_APPROVE = "Quem faz esta divisão não pode aprovar as parcelas depois.";
