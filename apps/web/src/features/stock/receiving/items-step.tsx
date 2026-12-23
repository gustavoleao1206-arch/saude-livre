"use client";
import { useState } from "react";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import { ChevronRight, CircleCheck, Plus, Trash2, TriangleAlert } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { count, day, focusClass } from "../center/common";
import { blankConsumable } from "../receipt-consumables";
import { useDesk } from "./desk";
import { fieldId, RemoteSelect, TextField } from "./fields";
import { blankItem, blankRefusal, type ReceiptValues } from "./form";
import { groupPendencies, MAX_REASON, PENDENCIES, type Line, type PendencyCode } from "./model";
import { ProductOptions, ReasonSelect } from "./item-detail";

const columns = "sm:grid-cols-[2rem_minmax(0,2fr)_6rem_minmax(0,1.3fr)_minmax(0,1.6fr)_1.25rem]";

export function ItemsStep({ warnings }: { warnings: string[] }) {
  const { lines, openLine, matching, outside } = useDesk();
  const { getValues, setValue } = useFormContext<ReceiptValues>();
  const [chosen, setChosen] = useState<PendencyCode | "all" | "pending">("all");
  const groups = groupPendencies(lines);
  const pending = lines.filter((l) => l.pendencies.length > 0);
  // O grupo que acabou de se resolver some: a lista volta a mostrar tudo, sem uma tela vazia no meio.
  const filter =
    (chosen === "pending" && pending.length) || groups.some((g) => g.code === chosen) ? chosen : ("all" as const);
  const shown =
    filter === "all" ? lines : filter === "pending" ? pending : (groups.find((g) => g.code === filter)?.lines ?? []);
  function add(kind: "items" | "consumables") {
    const index = getValues(kind).length;
    if (kind === "items") setValue("items", [...getValues("items"), structuredClone(blankItem)], { shouldDirty: true });
    else
      setValue("consumables", [...getValues("consumables"), structuredClone(blankConsumable)], { shouldDirty: true });
    openLine({ kind, index });
  }
  const chip = (key: typeof filter, label: string, total: number) => (
    <button
      key={key}
      type="button"
      aria-pressed={filter === key}
      onClick={() => setChosen(key)}
      className={`inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-sm ${focusClass} ${filter === key ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted"}`}
    >
      {label} <span className="font-semibold tabular-nums">{total}</span>
    </button>
  );
  return (
    <div className="space-y-3">
      <Warnings warnings={warnings} />
      <section aria-label="Itens da nota" className="overflow-hidden rounded-xl border bg-card">
        <div
          role="group"
          aria-label="Filtrar os itens"
          className="flex gap-2 overflow-x-auto border-b px-3 py-2 sm:flex-wrap sm:px-4"
        >
          {chip("all", "Todos", lines.length)}
          {groups.length > 1 && chip("pending", "Com pendência", pending.length)}
          {groups.map((g) => chip(g.code, g.label, g.lines.length))}
        </div>
        <p role="status" className="sr-only">
          {matching
            ? "Procurando as apresentações da nota"
            : `${count(shown.length, "item na lista", "itens na lista")}`}
        </p>
        {lines.length === 0 ? (
          <div
            {...fieldId("items")}
            tabIndex={-1}
            className="px-4 py-8 text-center text-sm text-muted-foreground outline-none"
          >
            A nota ainda não tem itens. Inclua as vacinas e os insumos que chegaram.
          </div>
        ) : (
          <>
            <div
              aria-hidden="true"
              className={`hidden gap-3 border-b bg-muted/50 px-4 py-2 text-xs font-semibold text-muted-foreground sm:grid ${columns}`}
            >
              <span>Nº</span>
              <span>Item da nota</span>
              <span className="text-right">Quantidade</span>
              <span>Lote e validade</span>
              <span>Situação</span>
            </div>
            <ul className="divide-y">
              {shown.map((line) => (
                <ItemLine key={line.key} line={line} matching={matching} open={() => openLine(line)} />
              ))}
            </ul>
          </>
        )}
        {outside.length > 0 && (
          <div data-outside className="space-y-2 border-t bg-muted/50 px-3 py-3 sm:px-4">
            <h3 className="text-sm font-semibold">Fora da entrada</h3>
            <ul className="space-y-2">
              {outside.map((o) => (
                <li key={o.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="min-w-0 flex-1 basis-52 [overflow-wrap:anywhere]">{o.title}</span>
                  <Button type="button" variant="outline" size="sm" onClick={o.restore}>
                    Pôr de volta
                    <span className="sr-only">: {o.title}</span>
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex flex-wrap gap-2 border-t px-3 py-2 sm:px-4">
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
      <Refusals />
    </div>
  );
}

/** O que a leitura da nota avisou, à vista: o primeiro aviso inteiro e os outros a um toque. */
export function Warnings({ warnings }: { warnings: string[] }) {
  const [first, ...rest] = warnings;
  if (!first) return null;
  const box = "rounded-xl border border-warning/40 bg-warning-soft px-4 py-2.5 text-sm text-warning";
  const text = (
    <>
      <TriangleAlert className="mr-2 inline size-4 align-text-bottom" aria-hidden="true" />
      <strong>Aviso da leitura:</strong> {first}
    </>
  );
  if (!rest.length) return <p className={box}>{text}</p>;
  return (
    <details className={box}>
      <summary className={`cursor-pointer rounded ${focusClass}`}>
        {text} <span className="font-semibold underline">e mais {count(rest.length, "aviso", "avisos")}</span>
      </summary>
      <ul className="list-disc space-y-1 pt-2 pl-8">
        {rest.map((w, i) => (
          <li key={i}>{w}</li>
        ))}
      </ul>
    </details>
  );
}

function ItemLine({ line, matching, open }: { line: Line; matching: boolean; open: () => void }) {
  const codes = [...new Set(line.pendencies.map((p) => p.code))];
  const [first, ...rest] = codes;
  return (
    <li>
      <button
        type="button"
        data-line={line.key}
        onClick={open}
        className={`grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-3 text-left hover:bg-muted/60 focus-visible:-outline-offset-2 sm:px-4 sm:py-2.5 ${focusClass} ${columns}`}
      >
        <span className="hidden text-sm tabular-nums text-muted-foreground sm:block">{line.number}</span>
        <span className="min-w-0">
          <span className="block font-semibold [overflow-wrap:anywhere] sm:line-clamp-2">
            <span className="sr-only sm:hidden">Item {line.number}: </span>
            {line.title}
          </span>
          {line.presentation && line.presentation !== line.title && (
            <span className="block truncate text-xs text-muted-foreground">{line.presentation}</span>
          )}
        </span>
        <span className="text-right text-sm font-medium tabular-nums">
          {line.quantity}
          {line.differs && <span className="block text-xs font-semibold text-warning">na entrada: {line.differs}</span>}
        </span>
        <span className="text-sm max-sm:col-span-2">
          {line.lots.length > 1 ? (
            <>
              {line.lots.length} lotes
              <span className="block text-xs text-muted-foreground max-sm:inline max-sm:before:content-['_·_']">
                próxima validade {line.nextExpiry ? day(line.nextExpiry) : "não informada"}
              </span>
            </>
          ) : line.lots[0]?.lotNumber ? (
            <>
              {line.lots[0].lotNumber}
              <span className="block text-xs text-muted-foreground max-sm:inline max-sm:before:content-['_·_']">
                {line.nextExpiry ? `vence ${day(line.nextExpiry)}` : "sem validade"}
              </span>
            </>
          ) : (
            <span className="text-muted-foreground">{line.kind === "items" ? "Sem lote" : "—"}</span>
          )}
        </span>
        <span className="flex flex-wrap items-center gap-1 max-sm:col-span-2">
          {first ? (
            <>
              <span className="inline-flex items-center gap-1.5 rounded-md bg-warning-soft px-2 py-1 text-xs font-semibold text-warning">
                <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                {first === "product" && matching ? "Procurando apresentação" : PENDENCIES[first]}
              </span>
              {rest.length > 0 && (
                <span className="text-xs font-medium text-muted-foreground">
                  +{rest.length}
                  <span className="sr-only"> pendências: {rest.map((c) => PENDENCIES[c]).join(", ")}</span>
                </span>
              )}
            </>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-md bg-success-soft px-2 py-1 text-xs font-semibold text-success">
              <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />
              Conferido{line.doses !== null && ` · ${count(line.doses, "dose", "doses")}`}
            </span>
          )}
        </span>
        <ChevronRight className="hidden size-4 text-muted-foreground sm:block" aria-hidden="true" />
      </button>
    </li>
  );
}

/** O que voltou na porta. Fica recolhido: a maior parte das notas não tem recusa. */
export function Refusals({ title = "Alguma vacina foi recusada na porta?" }: { title?: string }) {
  const { control } = useFormContext<ReceiptValues>();
  const { registry } = useDesk();
  const { fields, append, remove } = useFieldArray({ control, name: "refusals" });
  const values = useWatch({ control, name: "refusals" });
  return (
    <details className="rounded-xl border bg-card">
      <summary className={`cursor-pointer rounded-xl px-4 py-2.5 text-sm font-semibold ${focusClass}`}>
        {fields.length ? `Recusas na porta (${String(fields.length)})` : title}
      </summary>
      <div className="space-y-4 border-t p-4">
        {fields.map((f, i) => (
          <fieldset key={f.id} className="min-w-0 space-y-3 rounded-lg border p-3">
            <legend className="px-1 text-sm font-semibold">Recusa {i + 1}</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <RemoteSelect
                name={`refusals.${i}.productId`}
                label="Apresentação recusada"
                remote={registry.products}
                what="as apresentações"
                empty="Ainda não há apresentação de vacina cadastrada."
                required
              >
                {(rows) => <ProductOptions rows={rows} />}
              </RemoteSelect>
              <ReasonSelect name={`refusals.${i}.reason`} />
              <RemoteSelect
                name={`refusals.${i}.commercialUnit`}
                label="Unidade da recusa"
                remote={{ status: "ready", data: Object.entries(C.COMMERCIAL_UNIT_LABELS), reload: () => {} }}
                what="as unidades"
                empty=""
                required
              >
                {(rows) =>
                  rows.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))
                }
              </RemoteSelect>
              <TextField name={`refusals.${i}.quantity`} label="Quantidade recusada" type="number" required />
            </div>
            <TextField
              name={`refusals.${i}.note`}
              label="Descrição (opcional)"
              type="textarea"
              maxLength={MAX_REASON}
            />
            <Button type="button" variant="ghost" size="sm" onClick={() => remove(i)}>
              <Trash2 />
              Tirar a recusa {values[i] ? i + 1 : ""}
            </Button>
          </fieldset>
        ))}
        <Button type="button" variant="outline" size="sm" onClick={() => append(blankRefusal)}>
          <Plus />
          Registrar recusa
        </Button>
      </div>
    </details>
  );
}
