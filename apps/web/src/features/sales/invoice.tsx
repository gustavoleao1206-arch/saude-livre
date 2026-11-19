"use client";
import * as C from "@sl/contracts";
import { Table, dateLabel, formatMoney, Notice } from "./shared";
export function invoiceReduction(sale: Pick<C.Sale, "total" | "invoice">, newTotal: string) {
  let excess = C.moneyToCents(sale.total) - C.moneyToCents(newTotal);
  const amounts = new Map(sale.invoice.map((p) => [p.titleId, p.amount]));
  for (const p of [...sale.invoice].sort((a, b) => b.installment - a.installment)) {
    if (excess <= 0n) break;
    if (C.moneyToCents(p.settledAmount) > 0n) continue;
    const value = C.moneyToCents(p.amount),
      cut = excess < value ? excess : value;
    amounts.set(p.titleId, C.centsToMoney(value - cut));
    excess -= cut;
  }
  return { amounts, credit: C.centsToMoney(excess > 0n ? excess : 0n) };
}
export function InvoiceTable({ sale, newTotal }: { sale: Pick<C.Sale, "total" | "invoice">; newTotal?: string }) {
  const preview = newTotal !== undefined ? invoiceReduction(sale, newTotal) : null;
  return (
    <div className="space-y-3">
      <Table
        caption={preview ? "Fatura atual e nova fatura após cancelamento" : "Fatura da empresa"}
        labels={[
          "Parcela",
          "Vencimento",
          "Valor atual",
          "Baixado",
          "Situação",
          ...(preview ? ["Valor após cancelamento"] : []),
        ]}
      >
        {sale.invoice.map((p) => (
          <tr key={p.titleId}>
            <td>
              {p.installment}/{p.installments}
            </td>
            <td>{dateLabel(p.dueOn)}</td>
            <td>{formatMoney(p.amount)}</td>
            <td>{formatMoney(p.settledAmount)}</td>
            <td>{C.FINANCE_TITLE_STATUS_LABELS[p.status]}</td>
            {preview && (
              <td>
                {preview.amounts.get(p.titleId) === "0.00"
                  ? "Parcela cancelada"
                  : formatMoney(preview.amounts.get(p.titleId)!)}
              </td>
            )}
          </tr>
        ))}
      </Table>
      {!sale.invoice.length && <p>A fatura nasce na confirmação; cortesia não gera títulos.</p>}
      {preview && (
        <>
          <p>
            Crédito adicional a pagar à empresa: <strong>{formatMoney(preview.credit)}</strong>
          </p>
          <Notice>
            A redução começa na última parcela. Títulos com baixa permanecem; o excedente vira crédito a pagar à
            empresa. Títulos reduzidos são cancelados e substituídos.
          </Notice>
        </>
      )}
    </div>
  );
}
