"use client";
import { useId, useState } from "react";
import { useFormContext } from "react-hook-form";
import { CircleAlert, CircleCheck, CircleDashed, Plus, Search, TriangleAlert } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { count, day, focusClass } from "../../center/common";
import { blankConsumable } from "../../receipt-consumables";
import { useStock } from "../../shared";
import { useDesk } from "../desk";
import { fieldId } from "../fields";
import { blankItem, type ReceiptValues } from "../form";
import { Refusals } from "../items-step";
import type { Line, LineRef } from "../model";
import type { IdentifyMode } from "./identify";
import { dosesText, FILTERS, inFilter, matchesSearch, situationOf, unitText, type FilterKey } from "./rules";

export interface ListView {
  filter: FilterKey;
  text: string;
}

/** Os itens da nota: o que é, quanto chegou e o que falta em cada um. Filtro, busca e posição ficam como estavam. */
export function ItemList({
  view,
  setView,
  open,
  selected,
}: {
  view: ListView;
  setView: (view: ListView) => void;
  open: (line: LineRef, mode?: IdentifyMode) => void;
  selected: string | null;
}) {
  const { lines, ctx, matching, outside } = useDesk();
  const { getValues, setValue } = useFormContext<ReceiptValues>();
  const id = useId();
  const values = getValues();
  const rows = lines.map((line) => {
    const item = line.kind === "items" ? values.items[line.index] : undefined;
    return {
      line,
      item,
      codes: item ?? values.consumables[line.index],
      product: ctx.products.find((p) => p.id === item?.productId),
    };
  });
  const shown = rows.filter((r) => inFilter(view.filter, r) && matchesSearch(view.text, r.line, r.codes, r.product));
  function add(kind: "items" | "consumables") {
    const index = getValues(kind).length;
    if (kind === "items") setValue("items", [...getValues("items"), structuredClone(blankItem)], { shouldDirty: true });
    else
      setValue("consumables", [...getValues("consumables"), structuredClone(blankConsumable)], { shouldDirty: true });
    setView({ filter: "all", text: "" });
    open({ kind, index });
  }
  return (
    <div className="min-w-0 space-y-3">
      <section aria-label="Itens da nota" className="overflow-hidden rounded-xl border bg-card">
        <div className="space-y-2 border-b p-3">
          <div className="relative">
            <label htmlFor={id} className="sr-only">
              Buscar por produto, código de barras, código do fornecedor ou lote
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              id={id}
              type="search"
              value={view.text}
              autoComplete="off"
              maxLength={200}
              placeholder="Produto, código ou lote"
              className="pl-9"
              onChange={(e) => setView({ ...view, text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                // Leu a caixa ou achou um só: abre direto.
                if (shown.length === 1) open(shown[0]!.line);
              }}
            />
          </div>
          <div role="group" aria-label="Filtrar os itens" className="flex flex-wrap gap-1.5">
            {(Object.keys(FILTERS) as FilterKey[]).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={view.filter === key}
                onClick={() => setView({ ...view, filter: key })}
                className={`inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-sm ${focusClass} ${view.filter === key ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted"}`}
              >
                {FILTERS[key]}{" "}
                <span className="font-semibold tabular-nums">{rows.filter((r) => inFilter(key, r)).length}</span>
              </button>
            ))}
          </div>
        </div>
        <p role="status" className="sr-only">
          {matching
            ? "Procurando as vacinas da nota no catálogo"
            : count(shown.length, "item na lista", "itens na lista")}
        </p>
        {lines.length === 0 ? (
          <div
            {...fieldId("items")}
            tabIndex={-1}
            className="px-4 py-8 text-center text-sm text-muted-foreground outline-none"
          >
            A nota ainda não tem itens. Inclua as vacinas e os insumos que chegaram.
          </div>
        ) : shown.length === 0 ? (
          <div className="space-y-2 px-4 py-6 text-center text-sm text-muted-foreground">
            <p>Nenhum item com esse filtro ou busca.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => setView({ filter: "all", text: "" })}>
              Mostrar todos
            </Button>
          </div>
        ) : (
          <ul className="divide-y">
            {shown.map(({ line, item, product }) => (
              <Row
                key={line.key}
                line={line}
                name={product?.tradeName ?? line.title}
                about={
                  product
                    ? [product.manufacturer, product.volumeMl && C.volumeLabel(product.volumeMl)]
                        .filter(Boolean)
                        .join(" · ")
                    : null
                }
                amount={
                  item?.commercialUnit && item.quantity !== null
                    ? unitText(item.quantity, item.commercialUnit)
                    : line.quantity
                }
                held={!!item?.lots.some((l) => l.held)}
                refused={!!item?.refused}
                matching={matching}
                current={selected === line.key}
                open={(mode) => open(line, mode)}
              />
            ))}
          </ul>
        )}
        {outside.length > 0 && (
          <div data-outside className="space-y-2 border-t bg-muted/50 p-3">
            <h3 className="text-sm font-semibold">Fora da entrada</h3>
            <ul className="space-y-2">
              {outside.map((o) => (
                <li key={o.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">{o.title}</span>
                  <Button type="button" variant="outline" size="sm" onClick={o.restore}>
                    Pôr de volta
                    <span className="sr-only">: {o.title}</span>
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex flex-wrap gap-2 border-t px-3 py-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => add("items")}>
            <Plus />
            Vacina
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => add("consumables")}>
            <Plus />
            Insumo
          </Button>
        </div>
      </section>
      <Refusals title="Voltou na porta algo que não está nos itens?" />
    </div>
  );
}

const LOOK = {
  identify: { Icon: CircleAlert, tone: "text-warning" },
  pending: { Icon: TriangleAlert, tone: "text-warning" },
  identified: { Icon: CircleDashed, tone: "text-foreground" },
  conferred: { Icon: CircleCheck, tone: "text-success" },
} as const;

function Row({
  line,
  name,
  about,
  amount,
  held,
  refused,
  matching,
  current,
  open,
}: {
  line: Line;
  name: string;
  about: string | null;
  amount: string;
  held: boolean;
  refused: boolean;
  matching: boolean;
  current: boolean;
  open: (mode?: IdentifyMode) => void;
}) {
  const { session } = useStock();
  const [first, ...rest] = line.pendencies;
  const situation = situationOf(line);
  const { Icon, tone } = LOOK[situation];
  const lot = line.lots[0];
  const lots =
    line.lots.length > 1
      ? `${String(line.lots.length)} lotes · próxima validade ${line.nextExpiry ? day(line.nextExpiry) : "não informada"}`
      : lot?.lotNumber
        ? `Lote ${lot.lotNumber} · ${line.nextExpiry ? `Validade ${day(line.nextExpiry)}` : "sem validade"}`
        : line.kind === "items"
          ? "Sem lote"
          : null;
  const text =
    situation === "conferred"
      ? "Conferido"
      : situation === "identified"
        ? "Identificado. Falta conferir."
        : first!.code === "product" && matching
          ? "Procurando no catálogo…"
          : first!.message;
  const missing = first?.code === "product" && !matching && line.kind === "items";
  return (
    <li className={`relative ${current ? "bg-primary/5" : ""}`}>
      {current && <span className="absolute inset-y-0 left-0 w-1 bg-primary" aria-hidden="true" />}
      <button
        type="button"
        data-line={line.key}
        aria-current={current ? "true" : undefined}
        onClick={() => open()}
        className={`block w-full cursor-pointer px-4 py-3 text-left hover:bg-muted/60 focus-visible:-outline-offset-2 ${focusClass}`}
      >
        <span className="flex items-start justify-between gap-3">
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <span className="line-clamp-3 font-semibold">
              <span className="sr-only">Item {line.number}: </span>
              {name}
            </span>
            {about && <span className="block text-sm text-muted-foreground">{about}</span>}
          </span>
          <span className="shrink-0 text-right tabular-nums">
            <span className="block font-semibold">{amount}</span>
            {line.doses !== null && (
              <span className="block text-xs text-muted-foreground">{dosesText(line.doses)}</span>
            )}
          </span>
        </span>
        {lots && <span className="mt-1 block text-sm text-muted-foreground [overflow-wrap:anywhere]">{lots}</span>}
        <span className={`mt-1.5 flex items-start gap-1.5 text-sm font-medium ${tone}`}>
          <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {text}
            {rest.length > 0 && <span className="font-normal"> (e mais {rest.length})</span>}
          </span>
        </span>
        {(held || refused || line.differs) && (
          <span className="mt-1 block text-sm text-muted-foreground">
            {[
              held && "Com lote retido",
              refused && "Com doses recusadas",
              line.differs && `A nota traz ${line.quantity}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        )}
      </button>
      {missing && (
        <div className="flex flex-wrap gap-2 px-4 pb-3">
          <Button type="button" variant="outline" size="sm" onClick={() => open("search")}>
            Buscar no catálogo<span className="sr-only">: item {line.number}</span>
          </Button>
          {session.networkPermissions.includes("stock.catalog.manage") && (
            <Button type="button" variant="outline" size="sm" onClick={() => open("register")}>
              Cadastrar apresentação<span className="sr-only">: item {line.number}</span>
            </Button>
          )}
        </div>
      )}
    </li>
  );
}
/** O que a lista mostra ao abrir a conferência. */
export const useListView = () => useState<ListView>({ filter: "all", text: "" });
