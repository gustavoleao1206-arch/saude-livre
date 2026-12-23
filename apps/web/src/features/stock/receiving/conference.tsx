"use client";
import { useState } from "react";
import { FormProvider } from "react-hook-form";
import { ArrowLeft, Check, ChevronRight, CloudAlert, CloudCheck, Ellipsis, LoaderCircle } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { count, focusClass } from "../center/common";
import { dateLabel, formatMoney } from "../shared";
import type { SaveState } from "./autosave";
import { DeskContext } from "./desk";
import { ItemsStep } from "./items-step";
import { LineSheet } from "./item-detail";
import { nextPending, STEPS, type Step } from "./model";
import { NoteStep } from "./note-step";
import { DiscardDialog, MatchNotice, RegistryNotice, SaveNotice } from "./notices";
import { ReviewStep } from "./review-step";
import { useConference, type ConferenceProps } from "./use-conference";

const labels: Record<Step, string> = { nota: "Nota", itens: "Itens", revisao: "Revisão" };

export function Conference(props: ConferenceProps) {
  const { opened, registry, others, back, onReload, onDiscard } = props;
  const {
    form,
    values,
    unit,
    supplier,
    noteProblems,
    lines,
    progress,
    desk,
    save,
    match,
    impediments,
    step,
    line,
    field,
    title,
    goStep,
    openLine,
    goTo,
    confirm,
    sending,
    failure,
    unsure,
  } = useConference(props, false);
  const [discarding, setDiscarding] = useState(false);
  const name =
    supplier.state.status === "ready" ? supplier.state.name : opened.note?.issuerName || "Fornecedor a identificar";
  const total = C.MONEY_PATTERN.test(opened.note?.total ?? "") ? formatMoney(opened.note!.total) : null;
  const next = nextPending(lines, line ?? null);
  const action =
    step === "revisao" ? null : next && !(step === "nota" && noteProblems.length) ? (
      <Button type="button" onClick={() => openLine(next)}>
        {step === "itens" ? "Próxima pendência" : "Conferir itens"}
        <ChevronRight />
      </Button>
    ) : noteProblems.length && step === "itens" ? (
      <Button type="button" onClick={() => goTo(noteProblems[0]!.target)}>
        Completar a nota
        <ChevronRight />
      </Button>
    ) : (
      <Button type="button" onClick={() => goStep(step === "nota" ? "itens" : "revisao")}>
        {step === "nota" ? "Conferir itens" : "Revisar entrada"}
        <ChevronRight />
      </Button>
    );
  return (
    <DeskContext.Provider value={desk}>
      <FormProvider {...form}>
        <div className="space-y-3 pb-20 sm:pb-0">
          <header className="space-y-3 rounded-xl border bg-card px-3 py-3 sm:px-4">
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1 basis-60">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <button
                    type="button"
                    onClick={back}
                    className={`inline-flex min-h-6 cursor-pointer items-center gap-1 rounded font-medium text-link hover:underline ${focusClass}`}
                  >
                    <ArrowLeft className="size-3.5" aria-hidden="true" />
                    {others > 0 ? `Notas em conferência (${String(others)} a mais)` : "Notas em conferência"}
                  </button>
                  <SaveBadge state={save.state} retry={() => void save.save()} />
                </div>
                <h1
                  ref={title}
                  tabIndex={-1}
                  className="mt-1 text-lg font-bold tracking-tight text-primary outline-none [overflow-wrap:anywhere] sm:text-xl"
                >
                  {values.invoice.number ? `NF ${String(values.invoice.number)}` : "Nova entrada"} · {name}
                </h1>
                <p className="text-sm text-muted-foreground">
                  {unit.name}
                  {values.invoice.issuedOn && ` · ${dateLabel(values.invoice.issuedOn)}`}
                  {total && ` · ${total}`}
                </p>
              </div>
              <div className="flex items-center gap-2 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-30 max-sm:border-t max-sm:bg-card max-sm:p-3 max-sm:empty:hidden max-sm:[&>button]:flex-1">
                {action}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <nav aria-label="Etapas da entrada" className="flex items-center gap-1 text-sm">
                {STEPS.map((s, i) => {
                  const left = s === "nota" ? noteProblems.length : s === "itens" ? progress.pending : 0;
                  const done = s !== "revisao" && !left && (s === "nota" || progress.total > 0);
                  return (
                    <button
                      key={s}
                      type="button"
                      aria-current={s === step ? "step" : undefined}
                      onClick={() => goStep(s)}
                      className={`inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 font-medium ${focusClass} ${s === step ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
                    >
                      {done ? (
                        <Check className="size-3.5" aria-hidden="true" />
                      ) : (
                        <span aria-hidden="true">{i + 1}.</span>
                      )}
                      {labels[s]}
                      {left > 0 && (
                        <span
                          className={`rounded px-1.5 text-xs font-semibold ${s === step ? "bg-white/20" : "bg-warning-soft text-warning"}`}
                        >
                          {left}
                          <span className="sr-only"> {left === 1 ? "pendência" : "pendências"}</span>
                        </span>
                      )}
                      {done && <span className="sr-only">, sem pendência</span>}
                    </button>
                  );
                })}
              </nav>
              {progress.total > 0 && (
                <div className="flex min-w-40 flex-1 items-center gap-2 text-xs text-muted-foreground">
                  <progress
                    aria-label="Itens conferidos"
                    value={progress.ready}
                    max={progress.total}
                    className="h-1.5 w-full max-w-56 overflow-hidden rounded-full bg-muted [&::-moz-progress-bar]:bg-success [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-success"
                  />
                  <span className="whitespace-nowrap tabular-nums">
                    {progress.ready} de {progress.total} itens
                  </span>
                </div>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Opções da conferência"
                    className="ml-auto"
                  >
                    <Ellipsis />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuItem onSelect={back}>Guardar e continuar depois</DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" onSelect={() => setDiscarding(true)}>
                    Descartar conferência
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>
          <SaveNotice state={save.state} reload={onReload} back={back} />
          {step !== "nota" && values.items.length > 0 && (
            <RegistryNotice remote={registry.products} what="as apresentações de vacina" />
          )}
          {step !== "nota" && values.consumables.length > 0 && (
            <RegistryNotice remote={registry.consumables} what="os insumos" />
          )}
          {match.failed && <MatchNotice retry={match.retry} />}
          <form
            method="post"
            noValidate
            data-stock-autosave
            onSubmit={(e) => {
              e.preventDefault();
              if (step === "revisao") void confirm();
            }}
          >
            <fieldset disabled={sending} className="min-w-0">
              {step === "nota" ? (
                <NoteStep
                  fromXml={opened.fromXml}
                  branchPurchase={supplier.branchPurchase}
                  reloadSupplier={supplier.reload}
                />
              ) : step === "itens" ? (
                <ItemsStep warnings={opened.warnings} />
              ) : (
                <ReviewStep
                  values={values}
                  impediments={impediments}
                  sending={sending}
                  error={failure}
                  unsure={unsure}
                />
              )}
            </fieldset>
          </form>
          {line && <LineSheet line={line} field={field} close={() => openLine(null)} />}
        </div>
        {discarding && (
          <DiscardDialog
            close={() => setDiscarding(false)}
            discard={() =>
              save
                .settle()
                .then(onDiscard)
                .catch((error: unknown) => {
                  save.resume();
                  throw error;
                })
            }
          />
        )}
      </FormProvider>
    </DeskContext.Provider>
  );
}

function SaveBadge({ state, retry }: { state: SaveState; retry: () => void }) {
  if (state.status === "error")
    return (
      <span role="alert" className="inline-flex items-center gap-1.5 font-medium text-danger">
        <CloudAlert className="size-3.5" aria-hidden="true" />
        Ainda não guardada
        <button type="button" onClick={retry} className={`cursor-pointer rounded underline ${focusClass}`}>
          Tentar de novo
        </button>
      </span>
    );
  if (state.status !== "saved" && state.status !== "saving") return null;
  const Icon = state.status === "saved" ? CloudCheck : LoaderCircle;
  return (
    // Sem anunciar no leitor de tela: guarda sozinha a cada pausa. Só a falha interrompe.
    <span className="inline-flex items-center gap-1.5 text-muted-foreground">
      <Icon
        className={`size-3.5 ${state.status === "saving" ? "animate-spin motion-reduce:animate-none" : ""}`}
        aria-hidden="true"
      />
      {state.status === "saved" ? "Guardada" : "Guardando…"}
    </span>
  );
}
export const itemsLeft = (d: Pick<C.StockReceiptDraftSummary, "itemCount" | "pendingCount">) =>
  d.pendingCount > 0
    ? `${count(d.pendingCount, "item com pendência", "itens com pendência")} de ${String(d.itemCount)}`
    : d.itemCount > 0
      ? "Pronta para revisar"
      : "Sem itens";
