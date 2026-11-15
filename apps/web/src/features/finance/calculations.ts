import * as C from "@sl/contracts";
/** Date-only arithmetic: preserve the original day and clamp each target month independently. */
export function addMonthsClamped(date: string, months: number) {
  const d = new Date(`${date}T00:00:00Z`),
    y = d.getUTCFullYear(),
    m = d.getUTCMonth() + months;
  return new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), new Date(Date.UTC(y, m + 1, 0)).getUTCDate())))
    .toISOString()
    .slice(0, 10);
}
export function installmentPreview(amount: string, count: number, dueOn: string) {
  return C.splitInstallments(C.moneyToCents(amount), count).map((value, i) => ({
    installment: i + 1,
    amount: C.centsToMoney(value),
    dueOn: addMonthsClamped(dueOn, i),
  }));
}
export function groupingIssue(titles: C.FinanceTitleListItem[]) {
  if (!titles.length) return "Selecione ao menos um título.";
  const main = titles.filter((t) => t.origin !== "acquirer_debit");
  if (!main.length) return "Inclua recebíveis do mesmo adquirente para compensar os débitos.";
  if (main.some((t) => t.direction !== main[0]!.direction)) return "Selecione títulos da mesma direção.";
  const first = titles[0]!;
  const same = titles.every(
    (t) =>
      ["company", "supplier", "acquirer"].includes(t.counterparty.kind) &&
      t.counterparty.kind === first.counterparty.kind &&
      t.counterparty.id !== null &&
      t.counterparty.id === first.counterparty.id,
  );
  if (titles.length > 1 && !same) return "A baixa agrupada exige a mesma empresa, fornecedor ou adquirente.";
  if (titles.some((t) => t.origin === "acquirer_debit") && (!same || main[0]!.direction !== "receivable"))
    return "O débito entra negativo apenas na baixa dos recebíveis do mesmo adquirente.";
  return null;
}
