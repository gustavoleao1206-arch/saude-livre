"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { ProblemError, problemFieldErrors } from "@/lib/api/problem";
import { idempotencyKey } from "@/lib/api/idempotency";
import { useStockLocation } from "../center/url";
import { receiptFormSchema } from "../receipt-form";
import { useStock } from "../shared";
import { useAutosave, type SaveState, type SaveStatus, type Unsent } from "./autosave";
import type { Desk } from "./desk";
import { entryOf, formPath } from "./entry";
import { focusField, type Name } from "./fields";
import { draftForm, itemFromNote, supplyFromNote, type ReceiptValues } from "./form";
import { applyMatch, matchRequest, relocate } from "./match";
import {
  impedimentsOf,
  linesOf,
  noteImpediments,
  progressOf,
  sourceOf,
  STEPS,
  targetOf,
  type Context,
  type LineRef,
  type Step,
  type Target,
} from "./model";
import { useOrderPrices } from "./prices";
import { dataOf, useSupplier, type Registry } from "./registry";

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
  /** Quando foi guardada pela última vez. */
  savedAt?: string;
  warnings: string[];
  blocked?: SaveState;
  /** O que faltava guardar quando a pessoa saiu daqui sem conexão. */
  unsent?: Unsent;
}
export interface Done {
  /** A conferência que se encerrou, para sair da lista antes mesmo da próxima consulta. */
  draftId: string | null;
  receiptId: string | null;
  /** O que a API registrou: é dele que sai o comprovante, e não do que estava na tela. */
  receipt?: C.StockReceipt;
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
const STALE: Partial<Record<SaveStatus, string>> = {
  conflict: "Esta conferência foi alterada em outra tela. Abra a versão mais nova antes de confirmar.",
  gone: "Esta conferência já foi lançada ou descartada em outra tela.",
  taken: "Esta nota já está em conferência em outra tela. Continue por lá.",
  received: "A nota com esta chave de acesso já deu entrada.",
};

export interface ConferenceProps {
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
}

/**
 * A regra da conferência, num lugar só para as duas telas: o que está preenchido, o salvamento, a busca das apresentações,
 * as pendências e a confirmação. `byItem` liga a conferência por item da tela nova (ADR-0070).
 */
export function useConference(
  { opened, registry, today, onCreated, onLeave, onDone, remember }: ConferenceProps,
  byItem: boolean,
) {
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
  const ctx: Context = { source: opened.note, products, consumables, orders: supplier.orders, today, byItem };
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
    (registry.products.status === "loading" ||
      // Enquanto o fornecedor não chega, a busca nem começou: ainda não se sabe se falta a apresentação.
      (productsReady && (known === null ? supplier.state.status === "loading" : match.key !== known)));
  const impediments = impedimentsOf(values, lines, ctx, doc);
  if (matching)
    impediments.unshift({
      key: "matching",
      message: "Aguarde: as apresentações da nota ainda estão sendo procuradas.",
      target: { step: "itens", field: "" },
    });
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const unsure = failure !== undefined && (!(failure instanceof ProblemError) || failure.code === "internal_error");
  // A entrada foi enviada e a resposta se perdeu. Se a conferência sumiu, foi ela que entrou: repetir com a mesma chave só
  // traz a resposta que faltou.
  const sentAlready = unsure && (save.state.status === "gone" || save.state.status === "received");
  // A entrada é a da conferência que a pessoa vê (ADR-0070 §2.7): alterada em outra tela, primeiro abre a versão nova.
  if (byItem && !sentAlready && STALE[save.state.status])
    impediments.unshift({ key: "stale", message: STALE[save.state.status]!, target: { step: "revisao", field: "" } });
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
        const next = applyMatch(before, note, result, known, latest.current.products, byItem);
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
  }, [note, known, productsReady, stock, unitId, getValues, setValue, attempt, byItem]);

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
    if (byItem) {
      update({ passo: "itens", item: ref ? `${ref.kind}.${String(ref.index)}` : undefined }, !!line);
      if (at) focusField(at);
      return;
    }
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
    const parsed = receiptFormSchema.safeParse(byItem ? entryOf(getValues(), ctx) : getValues());
    if (!parsed.success) {
      for (const issue of parsed.error.issues)
        setError(formPath(issue.path.join(".")) as Name, { message: issue.message });
      return goTo(targetOf(formPath(parsed.error.issues[0]!.path.join("."))));
    }
    latch.current = true;
    setSending(true);
    let closing = opened.draft;
    try {
      // O último salvamento termina antes: a conferência não volta a existir depois da entrada.
      closing = await save.settle();
      const input = byItem ? { ...parsed.data, draft: closing } : parsed.data;
      const body = JSON.stringify(input);
      if (sent.current?.body !== body) sent.current = { body, key: idempotencyKey() };
      const receipt = await stock.createReceipt(input, sent.current.key);
      const lots = receipt.items.flatMap((i) => i.lots);
      onDone({
        draftId: closing?.id ?? null,
        receipt,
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
          draftId: closing?.id ?? null,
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
      const fields = problemFieldErrors(error)
        .filter((f) => f.path)
        .map((f) => ({ ...f, path: formPath(f.path) }));
      for (const f of fields) setError(f.path as Name, { message: f.message });
      const first = fields.map((f) => targetOf(f.path)).find((t) => t.step !== "revisao" || t.field !== "root");
      if (first) goTo(first);
    } finally {
      latch.current = false;
      setSending(false);
    }
  }
  return {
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
    matching,
    match: {
      failed: match.status === "error" && match.key === known,
      retry: () => {
        setMatch({ key: null, status: "loading" });
        setAttempt((n) => n + 1);
      },
    },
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
    /** A resposta não chegou: a entrada pode ou não ter sido registrada. */
    unsure,
    /** Sem resposta, e a conferência já saiu da lista: só falta repetir para receber o comprovante. */
    sentAlready,
  };
}
export type Conferring = ReturnType<typeof useConference>;
