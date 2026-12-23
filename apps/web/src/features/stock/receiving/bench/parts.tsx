"use client";
import type { ReactNode } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { focusClass } from "../../center/common";
import { useDesk } from "../desk";
import type { Name } from "../fields";
import { redistribute, type ItemValue, type ReceiptValues, type SourceItem } from "../form";
import { sourceOf } from "../model";
import { dataOf } from "../registry";
import { originOf, packText, type Origin } from "./rules";

/** Uma parte do painel do item: o título, a ajuda que muda a decisão e o conteúdo, sem mais um cartão em volta. */
export function Part({
  title,
  help,
  aside,
  children,
}: {
  title: string;
  help?: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="space-y-3 border-t px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 className="font-semibold text-primary">{title}</h3>
          {help && <p className="text-sm text-muted-foreground">{help}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

const ORIGINS: Record<Exclude<Origin, "none">, string> = {
  note: "Da nota",
  adjusted: "Ajustado na conferência",
  cleared: "Em branco",
  typed: "Preenchido na conferência",
};
/** De onde veio o valor de um campo; se é outro que o da nota, os dois lado a lado e a volta num toque. */
export function OriginNote({
  what,
  noted,
  current,
  restore,
}: {
  /** O nome do campo, para quem usa leitor de tela. */
  what: string;
  noted: string | null;
  current: string | null;
  restore?: () => void;
}) {
  const origin = originOf(noted, current);
  if (origin === "none") return null;
  const differs = origin === "adjusted" || origin === "cleared";
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <span className={differs ? "font-medium text-foreground" : undefined}>
        <span className="sr-only">{what}: </span>
        {ORIGINS[origin]}
      </span>
      {differs && (
        <>
          <span>
            Na nota: <span className="font-medium tabular-nums">{noted}</span>
          </span>
          {restore && (
            <button
              type="button"
              onClick={restore}
              className={`min-h-6 cursor-pointer rounded font-medium text-link underline ${focusClass}`}
            >
              Usar o da nota<span className="sr-only">: {what}</span>
            </button>
          )}
        </>
      )}
    </p>
  );
}

/** O que diferencia uma apresentação de outra parecida: marca, fabricante, volume, o que vem na caixa e o código. */
export function ProductSummary({ product }: { product: C.VaccineProduct }) {
  return (
    <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
      <p className="text-base font-semibold">{product.tradeName}</p>
      <p className="text-muted-foreground">
        {[product.manufacturer, product.volumeMl && C.volumeLabel(product.volumeMl), product.vaccineName]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <p>{packText(product)}</p>
      <p className="text-xs tabular-nums text-muted-foreground">
        {product.gtin ? `GTIN ${product.gtin}` : "Sem GTIN no cadastro"}
      </p>
    </div>
  );
}

/** Um item da entrada e as mudanças que levam as doses junto. */
export interface ItemDesk {
  index: number;
  name: `items.${number}`;
  item: ItemValue;
  product: C.VaccineProduct | undefined;
  products: C.VaccineProduct[];
  source: SourceItem | undefined;
  /** Muda o item e recalcula as doses que ninguém digitou. `known`: o catálogo com o que acabou de ser cadastrado. */
  change: (patch: Partial<ItemValue>, known?: C.VaccineProduct[]) => void;
  /** O mesmo, quando o campo já mudou sozinho: recebe o que havia antes. */
  follow: (before: Partial<ItemValue>) => void;
}
export function useItem(index: number): ItemDesk | null {
  const { control, getValues, setValue } = useFormContext<ReceiptValues>();
  const { registry, ctx } = useDesk();
  const name = `items.${index}` as const;
  const item = useWatch({ control, name }) as ItemValue | undefined;
  if (!item) return null;
  const products = dataOf(registry.products);
  const source = sourceOf(ctx.source, item._sourceNumber);
  const spread = (before: ItemValue, after: ItemValue, known: C.VaccineProduct[]) =>
    redistribute(before, after, source, known).forEach((lot, j) => {
      if (lot.doses !== after.lots[j]?.doses) setValue(`${name}.lots.${j}.doses`, lot.doses, { shouldDirty: true });
    });
  return {
    index,
    name,
    item,
    products,
    source,
    product: products.find((p) => p.id === item.productId),
    change(patch, known = products) {
      const before = structuredClone(getValues(name));
      const after = { ...before, ...patch };
      for (const [key, value] of Object.entries(patch))
        setValue(`${name}.${key}` as Name, value as never, { shouldDirty: true });
      spread(before, after, known);
      // O pedido é de uma apresentação: ao trocar a vacina, ele sai.
      if (
        patch.productId !== undefined &&
        after.orderItemId &&
        !ctx.orders.some((o) => o.itemId === after.orderItemId && o.productId === patch.productId)
      )
        setValue(`${name}.orderItemId`, null, { shouldDirty: true });
    },
    follow(shown) {
      const after = getValues(name);
      spread({ ...after, ...shown }, after, products);
    },
  };
}
