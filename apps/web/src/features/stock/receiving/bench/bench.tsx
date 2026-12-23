"use client";
import { useRef, useState } from "react";
import { FormProvider } from "react-hook-form";
import {
  ArrowLeft,
  Building2,
  Check,
  ChevronRight,
  CloudAlert,
  CloudCheck,
  Ellipsis,
  LoaderCircle,
} from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { count, focusClass } from "../../center/common";
import { dateLabel, formatMoney, timeLabel, useStock } from "../../shared";
import type { SaveState } from "../autosave";
import { DeskContext } from "../desk";
import type { Name } from "../fields";
import { Warnings } from "../items-step";
import { itemSignature, nextPending, STEPS, supplySignature, type LineRef, type Step } from "../model";
import { NoteStep } from "../note-step";
import { Alert, DiscardDialog, MatchNotice, RegistryNotice, SaveNotice } from "../notices";
import { useConference, type ConferenceProps } from "../use-conference";
import type { IdentifyMode } from "./identify";
import { ItemList, useListView } from "./list";
import { ItemPanel } from "./panel";
import { BenchReview } from "./review";
import { situationOf } from "./rules";

const LABELS: Record<Step, string> = { nota: "Nota", itens: "Itens", revisao: "Revisão" };

/**
 * A conferência da tela nova (ADR-0070): a lista de um lado e o item do outro, sem janela por cima. As regras, o salvamento
 * e a confirmação são os mesmos da tela anterior (`useConference`).
 */
export function Bench(props: ConferenceProps) {
  const { opened, registry, others, back, onReload, onDiscard } = props;
  const {
    form,
    values,
    ctx,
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
    title,
    goStep,
    openLine,
    goTo,
    confirm,
    sending,
    failure,
    unsure,
    sentAlready,
  } = useConference(props, true);
  const { session, timezone } = useStock();
  const [discarding, setDiscarding] = useState(false);
  const [view, setView] = useListView();
  const [ask, setAsk] = useState<{ n: number; mode?: IdentifyMode }>({ n: 0 });
  /** Onde a lista estava antes de abrir o item, na tela estreita. */
  const position = useRef(0);

  // Na tela larga, o painel nunca fica vazio: sem item escolhido, mostra o próximo que falta.
  const shown = line ?? nextPending(lines) ?? lines[0];
  const following = shown && nextPending(lines, shown);
  const upcoming =
    following && following.key !== shown.key ? following : nextPending(lines.filter((l) => l.key !== shown?.key));

  function open(ref: LineRef, mode?: IdentifyMode) {
    if (!line) position.current = window.scrollY;
    setAsk((old) => ({ n: old.n + 1, mode }));
    openLine(ref);
  }
  function close() {
    const key = line?.key;
    openLine(null);
    window.requestAnimationFrame(() => {
      window.scrollTo({ top: position.current });
      if (key) document.querySelector<HTMLElement>(`[data-line="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
    });
  }
  function confer() {
    if (!shown) return;
    if (!shown.conferred) {
      const { kind, index } = shown;
      const signature =
        kind === "items"
          ? itemSignature(
              form.getValues(`items.${index}`),
              ctx.products.find((p) => p.id === form.getValues(`items.${index}.productId`)),
            )
          : supplySignature(form.getValues(`consumables.${index}`));
      form.setValue(`${kind}.${String(index)}.conferredSignature` as Name, signature as never, { shouldDirty: true });
    }
    if (upcoming) open(upcoming);
    else goStep("revisao");
  }

  const name =
    supplier.state.status === "ready" ? supplier.state.name : opened.note?.issuerName || "Fornecedor a identificar";
  const total = C.MONEY_PATTERN.test(opened.note?.total ?? "") ? formatMoney(opened.note!.total) : null;
  const identify = lines.filter((l) => situationOf(l) === "identify").length;
  const next = nextPending(lines, line ?? null);
  const elsewhere = noteProblems.some((p) => p.key === "invoice.recipientCnpj") && values.invoice.recipientCnpj;
  const owner = elsewhere
    ? session.units.find((u) => u.id !== unit.id && u.legalEntityCnpj === C.normalizeCnpj(elsewhere))
    : undefined;
  const action =
    step === "revisao" ? null : next && !(step === "nota" && noteProblems.length) ? (
      <Button type="button" onClick={() => open(next)}>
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
        <div className="space-y-3">
          <header className="space-y-2.5 rounded-xl border bg-card px-4 py-3">
            <div className="flex flex-wrap items-start gap-x-3 gap-y-2.5">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="-ml-1.5"
                aria-label={others > 0 ? `Notas em conferência (${String(others)} a mais)` : "Notas em conferência"}
                title="Voltar às notas em conferência"
                onClick={back}
              >
                <ArrowLeft />
              </Button>
              <div className="min-w-0 flex-1 basis-64">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h1
                    ref={title}
                    tabIndex={-1}
                    className="text-xl font-bold tracking-tight text-primary outline-none sm:text-2xl"
                  >
                    Recebimento de vacinas
                  </h1>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-sm font-semibold text-primary">
                    <Building2 className="size-4" aria-hidden="true" />
                    {unit.name}
                  </span>
                </div>
                <p className="mt-1 text-sm [overflow-wrap:anywhere]">
                  <strong>{name}</strong>
                  {values.invoice.number ? ` · NF ${String(values.invoice.number)}` : " · nota sem número"}
                  {values.invoice.issuedOn && ` · ${dateLabel(values.invoice.issuedOn)}`}
                  {total && (
                    <>
                      {" · "}
                      <span className="whitespace-nowrap">{total}</span>
                    </>
                  )}
                </p>
              </div>
              <div className="ml-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-2 text-sm">
                <SaveBadge
                  state={save.state}
                  savedAt={opened.savedAt}
                  timeZone={timezone}
                  retry={() => void save.save()}
                />
                {action}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t pt-2.5">
              <Steps
                step={step}
                go={goStep}
                left={{ nota: noteProblems.length, itens: progress.pending, revisao: 0 }}
                empty={progress.total === 0}
              />
              {progress.total > 0 && (
                <div className="flex min-w-52 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <progress
                    aria-label="Itens conferidos"
                    value={progress.ready}
                    max={progress.total}
                    className="h-2 w-full max-w-40 overflow-hidden rounded-full bg-muted [&::-moz-progress-bar]:bg-success [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-success"
                  />
                  <span className="tabular-nums">
                    {progress.ready} de {count(progress.total, "item conferido", "itens conferidos")}
                    {identify > 0 && ` · ${String(identify)} para identificar`}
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
                  <DropdownMenuItem onSelect={back}>Salvar e continuar depois</DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" onSelect={() => setDiscarding(true)}>
                    Descartar conferência
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>
          {!sentAlready && <SaveNotice state={save.state} reload={onReload} back={back} />}
          {elsewhere && (
            <Alert>
              <p>
                A nota é do CNPJ {C.formatCnpj(elsewhere)}
                {owner ? `, de ${owner.name}` : ""}, e você está em {unit.name}. Nada muda sozinho:{" "}
                {owner
                  ? "para receber lá, troque de unidade no alto da página e envie a nota de novo."
                  : "confira o destinatário."}
              </p>
            </Alert>
          )}
          {step !== "nota" && values.items.length > 0 && (
            <RegistryNotice remote={registry.products} what="as apresentações de vacina" />
          )}
          {step !== "nota" && values.consumables.length > 0 && (
            <RegistryNotice remote={registry.consumables} what="os insumos" />
          )}
          {match.failed && <MatchNotice retry={match.retry} />}
          {step === "itens" ? (
            <div className="space-y-3">
              <Warnings warnings={opened.warnings} />
              <div className="grid items-start gap-4 lg:grid-cols-[minmax(20rem,25rem)_minmax(0,1fr)]">
                <div
                  className={`min-w-0 lg:sticky lg:top-24 lg:max-h-[calc(100dvh-7rem)] lg:overflow-y-auto ${line ? "max-lg:hidden" : ""}`}
                >
                  <ItemList view={view} setView={setView} open={open} selected={shown?.key ?? null} />
                </div>
                {shown && (
                  <div className={`min-w-0 ${line ? "" : "max-lg:hidden"}`}>
                    <ItemPanel
                      key={`${shown.key}:${String(ask.n)}`}
                      line={shown}
                      start={ask.mode}
                      announce={!!line && ask.n > 0}
                      last={!upcoming}
                      confer={confer}
                      skip={upcoming ? () => open(upcoming) : null}
                      leave={back}
                      close={close}
                    />
                  </div>
                )}
              </div>
            </div>
          ) : (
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
                ) : (
                  <BenchReview
                    values={values}
                    supplier={name}
                    impediments={impediments}
                    sending={sending}
                    error={failure}
                    unsure={unsure}
                  />
                )}
              </fieldset>
            </form>
          )}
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

function Steps({
  step,
  go,
  left,
  empty,
}: {
  step: Step;
  go: (step: Step) => void;
  left: Record<Step, number>;
  empty: boolean;
}) {
  return (
    <nav aria-label="Etapas do recebimento" className="flex items-center gap-1 text-sm">
      {STEPS.map((s, i) => {
        const done = s !== "revisao" && !left[s] && (s === "nota" || !empty);
        return (
          <button
            key={s}
            type="button"
            aria-current={s === step ? "step" : undefined}
            onClick={() => go(s)}
            className={`inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg px-3 font-medium ${focusClass} ${s === step ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
          >
            {done ? <Check className="size-4" aria-hidden="true" /> : <span aria-hidden="true">{i + 1}.</span>}
            {LABELS[s]}
            {left[s] > 0 && (
              <span
                className={`rounded px-1.5 text-xs font-semibold ${s === step ? "bg-white/20" : "bg-warning-soft text-warning"}`}
              >
                {left[s]}
                <span className="sr-only"> {left[s] === 1 ? "pendência" : "pendências"}</span>
              </span>
            )}
            {done && <span className="sr-only">, sem pendência</span>}
          </button>
        );
      })}
    </nav>
  );
}

function SaveBadge({
  state,
  savedAt,
  timeZone,
  retry,
}: {
  state: SaveState;
  savedAt?: string;
  timeZone: string;
  retry: () => void;
}) {
  if (state.status === "error")
    return (
      <span role="alert" className="inline-flex items-center gap-1.5 font-medium text-danger">
        <CloudAlert className="size-4" aria-hidden="true" />
        Falha ao salvar ·
        <button type="button" onClick={retry} className={`min-h-6 cursor-pointer rounded underline ${focusClass}`}>
          Tentar novamente
        </button>
      </span>
    );
  if (state.status !== "saved" && state.status !== "saving") return null;
  const at = state.at ?? savedAt;
  return (
    // Sem anunciar no leitor de tela: salva sozinha a cada pausa. Só a falha interrompe.
    <span className="inline-flex items-center gap-1.5 text-muted-foreground">
      {state.status === "saved" ? (
        <>
          <CloudCheck className="size-4" aria-hidden="true" />
          {at ? `Salvo às ${timeLabel(at, timeZone)}` : "Salvo"}
        </>
      ) : (
        <>
          <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          Salvando…
        </>
      )}
    </span>
  );
}
