import type { PurchaseSuggestion } from "@sl/contracts";
import { PURCHASE_SUGGESTION_USAGE_WINDOW_DAYS } from "@sl/contracts";
import { Input } from "@/components/ui/input";
import { draftDoses } from "@/features/purchases/suggestions-data";
import "./suggestions-table.css";

export type DraftFields = { packs: string; packPrice: string };
export type Product = PurchaseSuggestion["products"][number];
export const numberLabel = (value: number) => new Intl.NumberFormat("pt-BR").format(value);
export const defaultFields = (product: Product): DraftFields => ({
  packs: String(product.suggestedPacks),
  packPrice: "",
});
const columns = [
  ["usedLast90Days", `Usadas (${PURCHASE_SUGGESTION_USAGE_WINDOW_DAYS} dias)`],
  ["coverageNeed", "Necessidade na cobertura"],
  ["scheduled", "Agendadas"],
  ["pendingDoses", "Vendidas sem agendamento"],
  ["minimum", "Mínimo"],
  ["available", "Disponível"],
  ["openOrders", "Pedidos em aberto"],
  ["incomingTransfers", "Transferências a chegar"],
  ["suggestedDoses", "Sugestão (doses)"],
] as const;

export function SuggestionsTable({
  items,
  coverageDays,
  edits,
  errors,
  onEdit,
}: {
  items: PurchaseSuggestion[];
  coverageDays: number;
  edits: Record<string, DraftFields>;
  errors: Record<string, string>;
  onEdit: (product: Product, value: Partial<DraftFields>) => void;
}) {
  return (
    <div className="purchase-suggestions">
      <table className="purchase-suggestions-table" role="table">
        <caption className="pb-4 text-left text-sm text-muted-foreground">
          Sugestão de compra por vacina · cobertura de {numberLabel(coverageDays)} dias
        </caption>
        <thead role="rowgroup">
          <tr role="row">
            <th scope="col" role="columnheader">
              Vacina
            </th>
            {columns.map(([key, label]) => (
              <th key={key} scope="col" role="columnheader">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        {items.map((item) => (
          <tbody key={item.vaccineId} role="rowgroup">
            <tr role="row" className="purchase-suggestions-metrics">
              <th scope="row" role="rowheader" className="text-left">
                {item.vaccineName}
                {item.suggestedDoses === 0 && (
                  <p className="mt-2 text-sm font-normal text-muted-foreground">Sem compra nesta cobertura</p>
                )}
              </th>
              {columns.map(([key, label]) => (
                <td key={key} role="cell" className={key === "suggestedDoses" ? "bg-primary/5 font-semibold" : ""}>
                  <span className="purchase-suggestions-label" aria-hidden="true">
                    {label}
                  </span>
                  <span className="tabular-nums">{numberLabel(item[key])}</span>
                </td>
              ))}
            </tr>
            <tr role="row" className="purchase-suggestions-details">
              <td role="cell" colSpan={10}>
                <details className="rounded-lg border p-3 text-sm">
                  <summary className="min-h-6 cursor-pointer font-medium text-link focus-visible:outline-2 focus-visible:outline-ring">
                    Como calculamos<span className="sr-only">: {item.vaccineName}</span>
                  </summary>
                  <div className="mt-3 space-y-2">
                    <p>
                      Necessidade na cobertura ({numberLabel(item.coverageNeed)}) + agendadas (
                      {numberLabel(item.scheduled)}) + vendidas sem agendamento ({numberLabel(item.pendingDoses)}) +
                      mínimo ({numberLabel(item.minimum)}) − disponível ({numberLabel(item.available)}) − pedidos em
                      aberto ({numberLabel(item.openOrders)}) − transferências a chegar (
                      {numberLabel(item.incomingTransfers)}) = {numberLabel(item.suggestedDoses)} doses
                      {item.suggestedDoses === 0 ? " (aplicado o mínimo de zero)" : ""}.
                    </p>
                    <p>
                      A necessidade é o consumo médio por dia dos últimos {PURCHASE_SUGGESTION_USAGE_WINDOW_DAYS} dias ×
                      a cobertura, arredondado para cima: {numberLabel(item.usedLast90Days)} ÷{" "}
                      {PURCHASE_SUGGESTION_USAGE_WINDOW_DAYS} × {numberLabel(coverageDays)} ={" "}
                      {numberLabel(item.coverageNeed)} doses após arredondar. A sugestão nunca fica negativa: se o saldo
                      da conta for menor que zero, sugerimos zero doses.
                    </p>
                  </div>
                </details>
                {item.suggestedDoses > 0 && (
                  <div className="mt-4 space-y-3">
                    {item.products.length === 0 && (
                      <p className="text-sm text-muted-foreground">
                        Nenhuma apresentação ativa disponível para esta vacina.
                      </p>
                    )}
                    {item.products.map((product) => {
                      const fields = edits[product.id] ?? defaultFields(product);
                      const packsId = `${product.id}-packs`;
                      const priceId = `${product.id}-packPrice`;
                      const doses = draftDoses(Number(fields.packs), product.dosesPerPack);
                      return (
                        <fieldset key={product.id} className="min-w-0 rounded-lg border bg-background p-4">
                          <legend className="max-w-full break-words px-2 font-semibold">{product.tradeName}</legend>
                          <div className="grid min-w-0 items-end gap-4 sm:grid-cols-3">
                            <p className="text-sm text-muted-foreground">
                              {product.manufacturer} · {numberLabel(product.dosesPerPack)} doses por embalagem
                            </p>
                            <div className="space-y-2">
                              <label htmlFor={packsId} className="text-sm font-medium">
                                Embalagens
                              </label>
                              <Input
                                id={packsId}
                                type="number"
                                min={0}
                                max={100000}
                                step={1}
                                value={fields.packs}
                                onChange={(event) => onEdit(product, { packs: event.target.value })}
                                aria-invalid={!!errors[packsId]}
                                aria-describedby={`${packsId}-help${errors[packsId] ? ` ${packsId}-error` : ""}`}
                              />
                              <p id={`${packsId}-help`} className="text-sm text-muted-foreground">
                                = {Number.isFinite(doses) && Number.isInteger(doses) ? numberLabel(doses) : "—"} doses ·
                                0 tira a linha
                              </p>
                              <FieldError id={packsId} message={errors[packsId]} />
                            </div>
                            <div className="space-y-2">
                              <label htmlFor={priceId} className="text-sm font-medium">
                                Preço da embalagem (R$)
                              </label>
                              <Input
                                id={priceId}
                                inputMode="decimal"
                                value={fields.packPrice}
                                onChange={(event) => onEdit(product, { packPrice: event.target.value })}
                                aria-invalid={!!errors[priceId]}
                                aria-describedby={`${priceId}-help${errors[priceId] ? ` ${priceId}-error` : ""}`}
                              />
                              <p id={`${priceId}-help`} className="text-sm text-muted-foreground">
                                Ex.: 350,00. Obrigatório para incluir esta linha.
                              </p>
                              <FieldError id={priceId} message={errors[priceId]} />
                            </div>
                          </div>
                        </fieldset>
                      );
                    })}
                  </div>
                )}
              </td>
            </tr>
          </tbody>
        ))}
      </table>
    </div>
  );
}

export function FieldError({ id, message }: { id: string; message?: string }) {
  return message ? (
    <p id={`${id}-error`} className="text-sm text-danger">
      {message}
    </p>
  ) : null;
}
