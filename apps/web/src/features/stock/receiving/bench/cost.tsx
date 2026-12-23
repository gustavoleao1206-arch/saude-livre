"use client";
import { useFormContext, useWatch } from "react-hook-form";
import { TriangleAlert } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { focusClass } from "../../center/common";
import { formatMoney, useStock } from "../../shared";
import { useDesk } from "../desk";
import { CheckField, RemoteSelect } from "../fields";
import type { ReceiptValues } from "../form";
import { CostFields, Fold } from "../item-detail";
import { acceptedOf, allRefused } from "../model";
import { Part, type ItemDesk } from "./parts";
import { costOf, dosesText, ordersFor } from "./rules";

const money = (cents: bigint) => {
  const text = C.centsToMoney(cents);
  return C.MoneyValueSchema.safeParse(text).success ? formatMoney(text) : "fora do limite";
};
/** Quatro casas só quando há fração de centavo: "R$ 10,20", mas "R$ 33,3333". */
export const unitPrice = (text: string) =>
  text.endsWith("00") ? formatMoney(text.slice(0, -2)) : formatMoney(text, 4);
export const unitMoney = (ticks: bigint) => {
  const text = C.ticksToUnitPrice(ticks);
  return C.UnitPriceValueSchema.safeParse(text).success ? unitPrice(text) : "fora do limite";
};

/** O que o item custou e a qual pedido pertence. Os tributos já vêm dentro dos valores da nota: nada é somado de novo. */
export function CostPart({ desk, inconsistent }: { desk: ItemDesk; inconsistent: boolean }) {
  const { item, product, source, name } = desk;
  const { ctx } = useDesk();
  const { can } = useStock();
  const cost = costOf(item, product, ctx);
  const seesCosts = can("stock.costs.read");
  const back = allRefused(item, product, ctx);
  return (
    <Part title="Custo e pedido de compra">
      {seesCosts && (
        <>
          <dl className="grid grid-cols-3 gap-x-4 gap-y-1 text-right">
            {(
              [
                ["Valor do item", cost.line === null || cost.line < 0n ? "—" : money(cost.line)],
                ["Por embalagem", cost.perPack === null ? "—" : unitMoney(cost.perPack)],
                ["Por dose", cost.perDose === null ? "—" : unitMoney(cost.perDose)],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="font-semibold tabular-nums [overflow-wrap:anywhere]">{value}</dd>
              </div>
            ))}
          </dl>
          {cost.why ? (
            <p className="text-sm text-muted-foreground">{cost.why}</p>
          ) : (
            <details className="text-sm">
              <summary className={`cursor-pointer rounded text-link ${focusClass}`}>Ver cálculo</summary>
              <div className="space-y-2 pt-2 tabular-nums">
                <ul>
                  {cost.parts
                    .filter((p) => p.cents !== 0n || p.label === "Produto")
                    .map((p) => (
                      <li key={p.label} className="flex justify-between gap-4 border-b py-1">
                        <span>
                          {p.minus ? "− " : ""}
                          {p.label}
                        </span>
                        <span>{money(p.cents)}</span>
                      </li>
                    ))}
                  <li className="flex justify-between gap-4 py-1 font-semibold">
                    <span>Valor do item</span>
                    <span>{money(cost.line!)}</span>
                  </li>
                </ul>
                <p>
                  {item.isBonus
                    ? "Bonificação ou doação: as doses entram com custo zero."
                    : cost.entering !== cost.total
                      ? `Entram ${dosesText(cost.entering!)} das ${dosesText(cost.total!)}: ${money(cost.accepted!)} ÷ ${dosesText(cost.entering!)} = ${unitMoney(cost.perDose!)} por dose. A parte das recusadas não vira custo do estoque.`
                      : `${money(cost.accepted!)} ÷ ${dosesText(cost.entering!)} = ${unitMoney(cost.perDose!)} por dose.`}
                </p>
                <p className="text-muted-foreground">O preço de venda não muda com esta entrada.</p>
              </div>
            </details>
          )}
        </>
      )}
      {!back && (
        <>
          <CheckField
            name={`${name}.isBonus`}
            label="Bonificação ou doação (custo zero, sem pedido)"
            onPick={(on) => on && desk.change({ orderItemId: null })}
          />
          {!item.isBonus && <Order desk={desk} />}
        </>
      )}
      <Fold
        title="Valores, despesas e tributos da nota"
        hint={inconsistent ? "há um valor a conferir" : undefined}
        open={inconsistent}
      >
        <CostFields name={name} source={source} />
      </Fold>
    </Part>
  );
}

function Order({ desk: { item, index, product, name, change } }: { desk: ItemDesk }) {
  const { ctx, prices, retryPrices } = useDesk();
  const { control } = useFormContext<ReceiptValues>();
  const value = useWatch({ control, name: `${name}.orderItemId` }) as string | null;
  if (!product) return <p className="text-sm text-muted-foreground">Os pedidos aparecem com a vacina identificada.</p>;
  const { options, suggested } = ordersFor(item, acceptedOf(item, product, ctx), ctx.orders);
  if (!options.length)
    return (
      <p className="text-sm text-muted-foreground">
        Nenhum pedido aberto deste fornecedor, nesta unidade, para esta vacina. A entrada sem pedido pede uma
        justificativa na revisão.
      </p>
    );
  const text = (o: C.StockReceiptOrderItemOption) =>
    `Pedido ${String(o.orderNumber)} · faltam ${dosesText(o.pendingDoses)}`;
  return (
    <div className="space-y-2">
      {!value && suggested && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm">
          <p>
            <strong>{text(suggested)}</strong>
            {options.length > 1 && ` · há ${String(options.length - 1)} a mais na lista`}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => change({ orderItemId: suggested.itemId })}>
            Vincular ao pedido {suggested.orderNumber}
          </Button>
        </div>
      )}
      {(value || options.length > 1) && (
        <RemoteSelect
          name={`${name}.orderItemId`}
          label="Item do pedido"
          remote={{ status: "ready", data: options, reload: () => {} }}
          what="os pedidos"
          empty=""
          placeholder="Sem pedido"
          onPick={(id) => !id && change({ orderItemId: null })}
        >
          {(rows) =>
            rows.map((o) => (
              <option key={o.itemId} value={o.itemId}>
                {text(o)}
              </option>
            ))
          }
        </RemoteSelect>
      )}
      {prices.get(index) === true && (
        <p className="flex items-start gap-2 text-sm font-medium text-warning">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          Preço acima do pedido em mais de 5%. Confira antes de receber.
        </p>
      )}
      {prices.get(index) === null && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-warning">
          <p>Não foi possível comparar o preço com o pedido.</p>
          <Button type="button" variant="outline" size="sm" onClick={retryPrices}>
            Tentar de novo
          </Button>
        </div>
      )}
    </div>
  );
}
