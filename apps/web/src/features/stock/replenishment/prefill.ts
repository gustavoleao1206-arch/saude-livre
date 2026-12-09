import * as C from "@sl/contracts";
/** Só ids presentes nas opções carregadas e doses inteiras positivas entram no formulário. */
export function transferPrefill(
  search: string,
  request: boolean,
  unitId: string,
  options: {
    units: { id: string }[];
    products: { id: string }[];
    balances: { lot: { id: string } }[];
  },
) {
  const params = new URLSearchParams(search);
  const rawUnit = params.get(request ? "de" : "para");
  const unit = rawUnit && rawUnit !== unitId && options.units.some((u) => u.id === rawUnit) ? rawUnit : "";
  let ignored = !!rawUnit && !unit;
  const rawLines = params.get(request ? "itens" : "lotes");
  const lines: { id: string; doses: number }[] = [];
  const allowed = new Set(request ? options.products.map((p) => p.id) : options.balances.map((b) => b.lot.id));
  for (const value of rawLines?.split(",") ?? []) {
    const parts = value.split(":");
    const id = parts[0] ?? "",
      raw = parts[1] ?? "";
    const doses = Number(raw);
    if (
      parts.length !== 2 ||
      !allowed.has(id) ||
      !/^\d+$/.test(raw) ||
      !Number.isSafeInteger(doses) ||
      doses <= 0 ||
      lines.some((l) => l.id === id) ||
      lines.length >= C.STOCK_TRANSFER_MAX_LINES
    ) {
      ignored = true;
      continue;
    }
    lines.push({ id, doses });
  }
  return { unit, lines, ignored };
}
