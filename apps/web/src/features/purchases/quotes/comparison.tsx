import * as C from "@sl/contracts";
import { formatMoney } from "../money";
import { number } from "./common";
import "./quotes.css";

function Offer({ item, supplier }: { item: C.PurchaseQuoteItem; supplier: C.PurchaseQuoteSupplier }) {
  const price = supplier.prices.find((p) => p.itemId === item.id);
  if (!price) return <p>Não cotou este item</p>;
  const difference =
    item.lastCostPerDose === null
      ? null
      : C.ticksToUnitPrice(C.unitPriceToTicks(price.perDose) - C.unitPriceToTicks(item.lastCostPerDose));
  return (
    <div className="space-y-1">
      <p>{formatMoney(price.packPrice, 4)} / embalagem</p>
      <p>{formatMoney(price.perDose, 4)} / dose</p>
      {supplier.expired ? (
        <strong>Vencida — fora da escolha</strong>
      ) : (
        item.bestSupplierIds.includes(supplier.supplierId) && <strong>Menor preço</strong>
      )}
      {difference !== null && <p>Diferença por dose: {formatMoney(difference, 4)}</p>}
    </div>
  );
}
export function QuoteComparison({ quote }: { quote: C.PurchaseQuote }) {
  const complete = quote.suppliers.find((s) => s.supplierId === quote.comparison.cheapestCompleteSupplierId);
  return (
    <section className="min-w-0 space-y-4" aria-label="Comparação das propostas">
      <h2 className="text-xl font-semibold">Comparação das propostas</h2>
      <div
        className="quote-grid min-w-0 overflow-x-auto rounded-lg border"
        tabIndex={0}
        role="region"
        aria-label="Preços por item e fornecedor"
      >
        <table className="w-full text-left text-sm [&_td]:p-3 [&_th]:p-3">
          <caption className="sr-only">Preços por item e fornecedor</caption>
          <thead className="bg-muted">
            <tr>
              <th scope="col">Item</th>
              {quote.suppliers.map((s) => (
                <th scope="col" key={s.supplierId}>
                  {s.supplierName}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {quote.items.map((item) => (
              <tr key={item.id}>
                <th scope="row">
                  {item.tradeName}
                  {item.lastCostPerDose !== null && (
                    <p className="font-normal">
                      Último custo por dose: {formatMoney(item.lastCostPerDose, 4)} (referência)
                    </p>
                  )}
                </th>
                {quote.suppliers.map((s) => (
                  <td key={s.supplierId}>
                    <span className="quote-supplier-label font-semibold">{s.supplierName}</span>
                    <Offer item={item} supplier={s} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Totais por fornecedor</th>
              {quote.suppliers.map((s) => (
                <td key={s.supplierId}>
                  <span className="quote-supplier-label font-semibold">{s.supplierName}</span>
                  <p>Itens: {formatMoney(s.itemsTotal)}</p>
                  <p>Frete: {formatMoney(s.freight)}</p>
                  <p>Total: {formatMoney(s.total)}</p>
                  <p>
                    Cotou {number(s.quotedItems)} de {number(quote.items.length)}{" "}
                    {quote.items.length === 1 ? "item" : "itens"}
                  </p>
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="rounded-lg border bg-muted p-4">
        <p>
          Fornecedor completo mais barato:{" "}
          {complete && quote.comparison.cheapestCompleteTotal !== null
            ? `${complete.supplierName} · ${formatMoney(quote.comparison.cheapestCompleteTotal)}`
            : "Sem proposta válida completa"}
        </p>
        <p>
          Total da melhor combinação:{" "}
          {quote.comparison.bestCombinationTotal === null
            ? "Sem propostas válidas suficientes"
            : formatMoney(quote.comparison.bestCombinationTotal)}
        </p>
        <p>Itens que ninguém cotou: {number(quote.comparison.unquotedItems)}</p>
      </div>
    </section>
  );
}
