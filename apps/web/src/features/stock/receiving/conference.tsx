"use client";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  CloudAlert,
  CloudCheck,
  Ellipsis,
  LoaderCircle,
  TriangleAlert,
} from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ProblemError, problemFieldErrors, problemMessage } from "@/lib/api/problem";
import { idempotencyKey } from "@/lib/api/idempotency";
import { count, focusClass } from "../center/common";
import { useStockLocation } from "../center/url";
import { receiptFormSchema } from "../receipt-form";
import { dateLabel, formatMoney, Modal, useStock } from "../shared";
import { useAutosave, type SaveState, type Unsent } from "./autosave";
import { DeskContext, type Desk } from "./desk";
import { focusField, type Name } from "./fields";
import { draftForm, itemFromNote, supplyFromNote, type ReceiptValues } from "./form";
import { ItemsStep } from "./items-step";
import { LineSheet } from "./item-detail";
import { applyMatch, matchRequest, relocate } from "./match";
import {
  impedimentsOf,
  linesOf,
  nextPending,
  noteImpediments,
  progressOf,
  sourceOf,
  STEPS,
  targetOf,
  type LineRef,
  type Step,
  type Target,
} from "./model";
import { NoteStep } from "./note-step";
import { useOrderPrices } from "./prices";
import { dataOf, deniedMessage, useSupplier, type Registry, type Remote } from "./registry";
import { ReviewStep } from "./review-step";

/** Uma nota aberta na tela: a guardada na API ou a que ainda não deu para guardar. */
export interface Opened {
  /** Muda só quando a tela deve recomeçar do que está guardado. */
  key: string;
  /** Aberta sem número na API: a digitada ou a que não deu para guardar. */
  local: boolean;
  draft: { id: string; version: number } | null;
  note: C.NfeDraft | null;
  fromXml: boolean;
  values: ReceiptValues;
  /** Já está na API do jeito que abriu, ou é uma nota em branco. */
  saved: boolean;
  warnings: string[];
  blocked?: SaveState;
  /** O que faltava guardar quando a pessoa saiu daqui sem conexão. */
  unsent?: Unsent;
}
export interface Done {
  /** A conferência que se encerrou, para sair da lista antes mesmo da próxima consulta. */
  draftId: string | null;
  receiptId: string | null;
  duplicate: boolean;
  number: number | null;
  doses: number;
  consumables: number;
  /** Doses que a API bloqueou: retenção, temperatura fora da faixa e o que mais ela decidir. */
  held: number;
  reservationsLater: boolean;
}
type Removed = { key: string; title: string } & (
  | { kind: "items"; value: ReceiptValues["items"][number] }
  | { kind: "consumables"; value: ReceiptValues["consumables"][number] }
);
const labels: Record<Step, string> = { nota: "Nota", itens: "Itens", revisao: "Revisão" };

export function Conference({
  opened,
  registry,
  today,
  others,
  back,
  onCreated,
  onLeave,
  onDone,
  onReload,
  onDiscard,
  remember,
}: {
  opened: Opened;
  registry: Registry;
  today: string;
  /** Quantas outras notas esperam conferência. */
  others: number;
  back: () => void;
  onCreated: (draft: C.StockReceiptDraft) => void;
  onLeave: (last: Promise<Unsent | null>) => void;
  onDone: (done: Done) => void;
  /** Abre de novo do que está guardado. */
  onReload: () => void;
  onDiscard: (saved: { id: string; version: number } | null) => Promise<void>;
  /** Guarda na memória da página o que está preenchido, para voltar sem perder. */
  remember: (values: ReceiptValues) => void;
}) {
  const { stock, session, unitId } = useStock();
  const { params, update } = useStockLocation();
  const unit = session.units.find((u) => u.id === unitId)!;
  const form = useForm<ReceiptValues>({ defaultValues: opened.values });
  const { control, getValues, setValue, setError, clearErrors } = form;
  const values = useWatch({ control }) as ReceiptValues;
  const products = useMemo(() => dataOf(registry.products), [registry.products]);
  const consumables = useMemo(() => dataOf(registry.consumables), [registry.consumables]);
  const supplier = useSupplier(values.invoice.issuerCnpj);
  const supplierId = supplier.state.status === "ready" ? supplier.state.id : "";
  const ctx = { source: opened.note, products, consumables, orders: supplier.orders, today };
  const lines = linesOf(values, ctx);
  const progress = progressOf(lines);
  const doc = { supplier: supplier.state, branchPurchase: !!supplier.branchPurchase, unitCnpj: unit.legalEntityCnpj };
  const noteProblems = noteImpediments(values, doc);
  const { prices, retryPrices } = useOrderPrices(values, supplierId, products, supplier.orders);

  const save = useAutosave({
    stock,
    id: opened.draft?.id ?? null,
    version: opened.draft?.version ?? null,
    initial: draftForm(opened.values),
    saved: opened.saved,
    form: draftForm(values),
    pendingCount: progress.pending,
    create: (body, pendingCount, key) =>
      stock.createReceiptDraft(
        {
          unitId,
          source: opened.note ? C.receiptDraftSource(opened.note) : null,
          fromXml: opened.fromXml,
          form: body,
          pendingCount,
        },
        key,
      ),
    onCreated,
    onLeave,
    unsent: opened.unsent,
    blocked: opened.blocked,
  });
  useEffect(() => remember(values), [remember, values]);
  // O erro da última tentativa vale até a pessoa mexer no item ou no campo: aqui nada é validado a cada letra.
  useEffect(
    () =>
      form.subscribe({
        formState: { values: true },
        callback: ({ name }) => {
          if (name) clearErrors((/^(?:items|consumables|refusals)\.\d+/.exec(name)?.[0] ?? name) as Name);
        },
      }),
    [form, clearErrors],
  );

  // ---------------------------------------------------------------- fornecedor, pedido e apresentações
  useEffect(() => {
    if (supplier.state.status === "loading" || supplier.state.status === "error") return;
    if (getValues("supplierId") !== supplierId) setValue("supplierId", supplierId);
  }, [supplier.state.status, supplierId, getValues, setValue]);
  useEffect(() => {
    if (supplier.checkingOrders) return;
    getValues("items").forEach((item, i) => {
      if (
        item.orderItemId &&
        !supplier.orders.some((o) => o.itemId === item.orderItemId && o.productId === item.productId)
      )
        setValue(`items.${i}.orderItemId`, null, { shouldDirty: true });
    });
  }, [supplier.checkingOrders, supplier.orders, getValues, setValue]);
  const { note } = opened;
  const known = supplier.state.status === "ready" ? supplierId : supplier.state.status === "missing" ? "" : null;
  const productsReady = registry.products.status === "ready";
  const [match, setMatch] = useState<{ key: string | null; status: "loading" | "done" | "error"; error?: unknown }>({
    key: null,
    status: "done",
  });
  const [attempt, setAttempt] = useState(0);
  const matching =
    !!opened.note?.items.length &&
    (registry.products.status === "loading" || (known !== null && productsReady && match.key !== known));
  const impediments = impedimentsOf(values, lines, ctx, doc);
  if (matching)
    impediments.unshift({
      key: "matching",
      message: "Aguarde: as apresentações da nota ainda estão sendo procuradas.",
      target: { step: "itens", field: "" },
    });
  const draftId = opened.draft?.id ?? null;
  const asked = params.get("passo");
  const step: Step = STEPS.includes(asked as Step) ? (asked as Step) : opened.note ? "itens" : "nota";
  const m = /^(items|consumables)\.(\d+)$/.exec(params.get("item") ?? "");
  const line = m && step === "itens" ? lines.find((l) => l.kind === m[1] && l.index === Number(m[2])) : undefined;
  const latest = useRef({ products, onDone, draftId, line, update });
  useEffect(() => {
    latest.current = { products, onDone, draftId, line, update };
  });
  useEffect(() => {
    if (!note?.items.length || known === null || !productsReady) return;
    let live = true;
    stock.matchReceiptItems(matchRequest(unitId, known, note)).then(
      (result) => {
        if (!live) return;
        if (result.existingReceiptId) {
          latest.current.onDone({
            draftId: latest.current.draftId,
            receiptId: result.existingReceiptId,
            duplicate: true,
            number: note.number,
            doses: 0,
            consumables: 0,
            held: 0,
            reservationsLater: false,
          });
          return;
        }
        const before = getValues();
        const next = applyMatch(before, note, result, known, latest.current.products);
        // Um item reconhecido como insumo muda de lista: o painel aberto continua no mesmo item da nota.
        const { line: showing, update: go } = latest.current;
        const moved = showing && relocate(before, next, showing);
        if (moved && (moved.kind !== showing.kind || moved.index !== showing.index))
          go({ item: `${moved.kind}.${String(moved.index)}` }, true);
        setValue("items", next.items);
        setValue("consumables", next.consumables);
        setValue("matchedWith", next.matchedWith);
        setMatch({ key: known, status: "done" });
      },
      (error: unknown) => live && setMatch({ key: known, status: "error", error }),
    );
    return () => {
      live = false;
    };
  }, [note, known, productsReady, stock, unitId, getValues, setValue, attempt]);

  // ---------------------------------------------------------------- etapas, itens e foco
  const [field, setField] = useState<string>();
  const title = useRef<HTMLHeadingElement>(null);
  function goStep(next: Step) {
    setField(undefined);
    update({ passo: next, item: undefined });
    window.requestAnimationFrame(() => title.current?.focus({ preventScroll: true }));
  }
  function openLine(ref: LineRef | null, at?: string) {
    setField(at);
    const first = ref && lines.find((l) => l.kind === ref.kind && l.index === ref.index)?.pendencies[0]?.field;
    update({ passo: "itens", item: ref ? `${ref.kind}.${String(ref.index)}` : undefined }, !!line);
    // Trocar de item com o painel aberto não o abre de novo: o foco vai para o item novo aqui.
    if (line && ref && !window.matchMedia?.("(pointer: coarse)").matches && (at ?? first)) focusField((at ?? first)!);
  }
  function goTo(target: Target) {
    if (target.line) return openLine(target.line, target.field);
    setField(undefined);
    update({ passo: target.step, item: undefined });
    if (target.field) focusField(target.field);
    else window.requestAnimationFrame(() => title.current?.focus({ preventScroll: true }));
  }
  const change = () => setValue("confirmation", false);
  // As linhas tiradas agora voltam como estavam; um item da nota retirado antes volta como veio na nota.
  const [removed, setRemoved] = useState<Removed[]>([]);
  const inside = new Set([...values.items, ...values.consumables].map((l) => l._sourceNumber));
  const outside: Desk["outside"] = [
    ...(note?.items ?? [])
      .filter((source) => !inside.has(source.itemNumber))
      .map((source) => {
        const was = removed.find((r) => r.value._sourceNumber === source.itemNumber);
        return {
          key: `nota:${String(source.itemNumber)}`,
          title: `Item ${String(source.itemNumber)}: ${source.description}`,
          restore: () =>
            put(was ?? { key: "", title: "", kind: "items", value: itemFromNote(source, products, opened.fromXml) }),
        };
      }),
    ...removed
      .filter((r) => r.value._sourceNumber === undefined)
      .map((r) => ({ key: r.key, title: r.title, restore: () => put(r) })),
  ];
  function put(line: Removed) {
    if (line.kind === "items") setValue("items", [...getValues("items"), line.value]);
    else setValue("consumables", [...getValues("consumables"), line.value]);
    setRemoved((old) => old.filter((r) => r.key !== line.key));
    change();
  }
  const desk: Desk = {
    registry,
    ctx,
    lines,
    supplier: supplier.state,
    prices,
    retryPrices,
    matching,
    outside,
    goTo,
    openLine: (ref) => openLine(ref),
    toConsumable(index) {
      const item = getValues("items")[index];
      const source = sourceOf(opened.note, item?._sourceNumber);
      if (!item || !source) return;
      const next = getValues("consumables").length;
      setValue("consumables", [
        ...getValues("consumables"),
        { ...supplyFromNote(source, item.invoiceItemNumber !== null), _match: item._match },
      ]);
      setValue(
        "items",
        getValues("items").filter((_, i) => i !== index),
      );
      change();
      update({ item: `consumables.${String(next)}` }, true);
    },
    toVaccine(index) {
      const supply = getValues("consumables")[index];
      const source = sourceOf(opened.note, supply?._sourceNumber);
      if (!supply || !source) return;
      const next = getValues("items").length;
      setValue("items", [
        ...getValues("items"),
        { ...itemFromNote(source, products, supply.invoiceItemNumber !== null), _match: supply._match },
      ]);
      setValue(
        "consumables",
        getValues("consumables").filter((_, i) => i !== index),
      );
      change();
      update({ item: `items.${String(next)}` }, true);
    },
    removeLine(ref) {
      const title = lines.find((l) => l.kind === ref.kind && l.index === ref.index)?.title ?? "Item";
      const value = getValues(ref.kind)[ref.index];
      if (!value) return;
      setRemoved((old) => [
        ...old.filter((r) => value._sourceNumber === undefined || r.value._sourceNumber !== value._sourceNumber),
        { key: idempotencyKey(), title, kind: ref.kind, value: structuredClone(value) } as Removed,
      ]);
      if (ref.kind === "items")
        setValue(
          "items",
          getValues("items").filter((_, i) => i !== ref.index),
        );
      else
        setValue(
          "consumables",
          getValues("consumables").filter((_, i) => i !== ref.index),
        );
      change();
      update({ item: undefined }, true);
    },
  };

  // ---------------------------------------------------------------- confirmação
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const latch = useRef(false);
  // A mesma nota, com os mesmos dados, vai sempre com a mesma chave: repetir o envio não repete a entrada.
  const sent = useRef<{ body: string; key: string } | null>(null);
  async function confirm() {
    if (latch.current) return;
    clearErrors();
    setFailure(undefined);
    if (impediments.length) return goTo(impediments[0]!.target);
    if (!getValues("confirmation")) {
      setError("confirmation", { message: "Marque para confirmar a entrada" });
      return focusField("confirmation");
    }
    const parsed = receiptFormSchema.safeParse(getValues());
    if (!parsed.success) {
      for (const issue of parsed.error.issues) setError(issue.path.join(".") as Name, { message: issue.message });
      return goTo(targetOf(parsed.error.issues[0]!.path.join(".")));
    }
    latch.current = true;
    setSending(true);
    const body = JSON.stringify(parsed.data);
    if (sent.current?.body !== body) sent.current = { body, key: idempotencyKey() };
    let closing = draftId;
    try {
      // O último salvamento termina antes: a conferência não volta a existir depois da entrada.
      closing = (await save.settle())?.id ?? null;
      const receipt = await stock.createReceipt(parsed.data, sent.current.key);
      const lots = receipt.items.flatMap((i) => i.lots);
      onDone({
        draftId: closing,
        receiptId: receipt.id,
        duplicate: false,
        number: parsed.data.invoice.number,
        doses: lots.reduce((n, l) => n + l.doses, 0),
        consumables: parsed.data.consumables?.length ?? 0,
        held: lots.reduce((n, l) => n + l.blockedDoses, 0),
        reservationsLater: receipt.reservationSyncPending ?? false,
      });
    } catch (error) {
      if (error instanceof ProblemError && error.code === "stock.receipt_duplicate") {
        onDone({
          draftId: closing,
          receiptId: error.problem.existingId ?? null,
          duplicate: true,
          number: parsed.data.invoice.number,
          doses: 0,
          consumables: 0,
          held: 0,
          reservationsLater: false,
        });
        return;
      }
      save.resume();
      setFailure(error);
      const fields = problemFieldErrors(error).filter((f) => f.path);
      for (const f of fields) setError(f.path as Name, { message: f.message });
      const first = fields.map((f) => targetOf(f.path)).find((t) => t.step !== "revisao" || t.field !== "root");
      if (first) goTo(first);
    } finally {
      latch.current = false;
      setSending(false);
    }
  }
  const unsure = failure !== undefined && (!(failure instanceof ProblemError) || failure.code === "internal_error");

  const [discarding, setDiscarding] = useState(false);
  const [discardError, setDiscardError] = useState<unknown>();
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
          {match.status === "error" && match.key === known && (
            <Alert>
              <p>
                Não foi possível procurar as apresentações pelos códigos da nota. Escolha em cada item ou tente de novo.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setMatch({ key: null, status: "loading" });
                  setAttempt((n) => n + 1);
                }}
              >
                Tentar de novo
              </Button>
            </Alert>
          )}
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
          <Modal
            title="Descartar esta conferência?"
            description="O que foi preenchido se perde. O estoque não muda, e a nota pode ser enviada de novo."
            onClose={() => setDiscarding(false)}
          >
            {discardError !== undefined && (
              <p role="alert" className="text-sm text-danger">
                {problemMessage(discardError)}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" onClick={() => setDiscarding(false)}>
                Continuar conferindo
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={async () => {
                  setDiscardError(undefined);
                  try {
                    await onDiscard(await save.settle());
                  } catch (error) {
                    setDiscardError(error);
                    save.resume();
                  }
                }}
              >
                Descartar
              </Button>
            </div>
          </Modal>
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
/** Sem o cadastro na tela, "sem apresentação" pode ser só a consulta que falhou: a lista diz qual é o caso. */
function RegistryNotice({ remote, what }: { remote: Remote<unknown[]>; what: string }) {
  if (remote.status !== "error") return null;
  return (
    <Alert>
      <p>
        {remote.denied
          ? deniedMessage(what)
          : `Não foi possível carregar ${what}. O que já foi escolhido continua guardado.`}
      </p>
      {!remote.denied && (
        <Button type="button" variant="outline" size="sm" onClick={remote.reload}>
          Tentar de novo
        </Button>
      )}
    </Alert>
  );
}
function Alert({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-warning/40 bg-warning-soft px-4 py-2.5 text-sm text-warning"
    >
      <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
      {children}
    </div>
  );
}
function SaveNotice({ state, reload, back }: { state: SaveState; reload: () => void; back: () => void }) {
  // Recusada pela API, e não por falta de conexão: tentar de novo não resolve, e a pessoa precisa saber o motivo.
  if (state.status === "error" && state.error instanceof ProblemError && state.error.status < 500)
    return (
      <Alert>
        <p>
          A conferência não pôde ser guardada. {problemMessage(state.error)}
          {(state.error.problem.errors ?? []).slice(0, 3).map((e) => ` ${e.message.replace(/\.$/, "")}.`)}
        </p>
      </Alert>
    );
  if (state.status === "conflict")
    return (
      <Alert>
        <p>Esta conferência foi alterada em outra tela. Para não apagar aquela parte, nada mais é guardado daqui.</p>
        <Button type="button" variant="outline" size="sm" onClick={reload}>
          Abrir a versão mais nova
        </Button>
      </Alert>
    );
  if (state.status === "gone")
    return (
      <Alert>
        <p>Esta conferência já foi lançada ou descartada em outra tela.</p>
        <Button type="button" variant="outline" size="sm" onClick={back}>
          Ver as notas em conferência
        </Button>
      </Alert>
    );
  if (state.status === "taken")
    return (
      <Alert>
        <p>Esta nota já está em conferência em outra tela. O que for preenchido aqui não fica guardado.</p>
        <Button type="button" variant="outline" size="sm" onClick={back}>
          Ver as notas em conferência
        </Button>
      </Alert>
    );
  if (state.status === "received") {
    const receipt = state.error instanceof ProblemError ? state.error.problem.existingId : undefined;
    return (
      <Alert>
        <p>A nota com esta chave de acesso já deu entrada. Confira a chave ou descarte a conferência.</p>
        {receipt && (
          <Button asChild variant="outline" size="sm">
            <Link href={`/estoque/recebimentos/${receipt}`}>Ver o recebimento</Link>
          </Button>
        )}
      </Alert>
    );
  }
  return null;
}
export const itemsLeft = (d: Pick<C.StockReceiptDraftSummary, "itemCount" | "pendingCount">) =>
  d.pendingCount > 0
    ? `${count(d.pendingCount, "item com pendência", "itens com pendência")} de ${String(d.itemCount)}`
    : d.itemCount > 0
      ? "Pronta para revisar"
      : "Sem itens";
