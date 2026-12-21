"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, CircleCheck, FileText, PencilLine, X } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ProblemError, problemMessage } from "@/lib/api/problem";
import { formatMoney, StockPage, SupplyError, dateTime, useLoad, useStock } from "../shared";
import { count, focusClass } from "../center/common";
import { useStockLocation, validId } from "../center/url";
import { useActiveUnit } from "@/lib/session/session-provider";
import { ReceiptFormPage } from "../receipt-form";
import { useWorkspace } from "../workspace/rollout";
import { Conference, itemsLeft, type Done, type Opened } from "./conference";
import { blankReceipt, draftForm, valuesFromDraft, valuesFromNote, type ReceiptValues } from "./form";
import { linesOf, progressOf } from "./model";
import { NoteUpload, type ReadNote } from "./note-upload";
import { dataOf, useRegistry } from "./registry";

/** O endereço da nota que ainda não tem número na API: a digitada ou a que não deu para guardar. */
const LOCAL = "nova";

export function NewEntryPage() {
  const view = useWorkspace();
  if (!view.redesign) return <ReceiptFormPage />;
  return (
    <StockPage title="Nova entrada" permission="stock.receive" ownHeading>
      <ReceivingDesk />
    </StockPage>
  );
}

const todayIn = (timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

type LocalNote = Omit<Opened, "key" | "local">;
interface FileNote {
  file: string;
  message: string;
  receiptId?: string;
}

function ReceivingDesk() {
  const { session, stock, unitId, timezone } = useStock();
  const { params, update } = useStockLocation();
  const registry = useRegistry();
  const unit = session.units.find((u) => u.id === unitId)!;
  const products = useMemo(() => dataOf(registry.products), [registry.products]);
  const today = todayIn(timezone);
  const wanted = params.get("conferencia");
  const id = validId(wanted);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [files, setFiles] = useState<FileNote[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const sequence = useRef(0);
  const kept = useRef<ReceiptValues | null>(null);
  // O último envio de quem saiu de uma conferência: a lista e a nota só são lidas depois dele.
  const leaving = useRef<Promise<void>>(Promise.resolve());

  const drafts = useLoad(
    useCallback(async () => {
      await leaving.current;
      return (await stock.receiptDrafts({ unitId })).items;
    }, [stock, unitId]),
  );
  const { reload: reloadDrafts } = drafts;
  // O que acabou de dar entrada ou de ser descartado sai da lista na hora, sem esperar a consulta seguinte.
  const [closed, setClosed] = useState<string[]>([]);
  const list = drafts.data?.filter((d) => !closed.includes(d.id));
  const drop = (draftId: string | null) => draftId && setClosed((old) => [...old, draftId]);
  const [attempt, setAttempt] = useState(0);
  const missing = !!id && opened?.draft?.id !== id;
  const stored = useLoad(
    useCallback(async () => {
      void attempt;
      if (!missing || !id) return null;
      await leaving.current;
      return stock.receiptDraft(id);
    }, [stock, id, missing, attempt]),
  );
  const nextKey = useCallback(() => `conferencia-${String(++sequence.current)}`, []);
  const otherUnit = !!id && !!stored.data && stored.data.unitId !== unitId;
  // Saiu desta nota: ao voltar, ela é lida de novo do que ficou guardado.
  if (opened?.draft && wanted !== opened.draft.id && wanted !== LOCAL) setOpened(null);
  // A nota pedida no endereço chegou: vira a conferência aberta (padrão de ajuste durante a renderização).
  if (missing && stored.data?.id === id && stored.data.unitId === unitId) {
    const d = stored.data;
    setOpened({
      key: `guardada-${d.id}-${String(d.version)}-${String(attempt)}`,
      local: false,
      draft: { id: d.id, version: d.version },
      note: d.source as C.NfeDraft | null,
      fromXml: d.fromXml,
      values: valuesFromDraft(unitId, d.form),
      saved: true,
      warnings: d.source?.warnings ?? [],
    });
  }

  const go = useCallback(
    (conferencia: string | undefined, passo?: string, replace = false) => {
      update({ conferencia, passo, item: undefined }, replace);
    },
    [update],
  );
  // A nota digitada ganhou número na API: o endereço passa a ser o dela, sem recomeçar a tela.
  const createdId = opened?.local ? opened.draft?.id : undefined;
  useEffect(() => {
    if (createdId && wanted === LOCAL) update({ conferencia: createdId }, true);
  }, [createdId, wanted, update]);
  // Trocou de unidade: a conferência aberta era da outra, e fica guardada lá.
  useEffect(() => {
    if (otherUnit) return;
    const leave = () => update({ conferencia: undefined, passo: undefined, item: undefined }, true);
    window.addEventListener("unit-did-change", leave);
    return () => window.removeEventListener("unit-did-change", leave);
  }, [otherUnit, update]);
  function close() {
    go(undefined);
    reloadDrafts();
    window.requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-desk-title]")?.focus());
  }
  function openLocal(next: LocalNote, passo: string) {
    kept.current = next.values;
    setDone(null);
    setOpened({ ...next, local: true, key: nextKey() });
    go(LOCAL, passo);
  }
  const blank = () => {
    setFiles([]);
    setNotice(null);
    openLocal(
      {
        draft: null,
        note: null,
        fromXml: false,
        values: blankReceipt(unitId, unit.legalEntityCnpj),
        saved: true,
        warnings: [],
      },
      "nota",
    );
  };

  /** Guarda cada nota lida e abre a primeira. Uma que falhe não impede as outras. */
  async function receive(notes: ReadNote[], problems: FileNote[]) {
    const messages = [...problems];
    let first: { kind: "stored"; draft: C.StockReceiptDraft } | { kind: "local"; next: LocalNote } | null = null;
    let resumed: string | null = null;
    for (const { file, note, fromXml, warnings } of notes) {
      const values = valuesFromNote(blankReceipt(unitId, unit.legalEntityCnpj), note, products, fromXml);
      const lines = linesOf(values, {
        source: note,
        products,
        consumables: dataOf(registry.consumables),
        orders: [],
        today,
      });
      const source = C.receiptDraftSource({ ...note, warnings });
      try {
        const draft = await stock.createReceiptDraft({
          unitId,
          source,
          fromXml,
          form: draftForm(values),
          pendingCount: progressOf(lines).pending,
        });
        first ??= { kind: "stored", draft };
      } catch (error) {
        const code = error instanceof ProblemError ? error.code : null;
        const existing = error instanceof ProblemError ? error.problem.existingId : undefined;
        if (code === "stock.receipt_duplicate")
          messages.push({ file, message: "Esta nota já deu entrada.", receiptId: existing ?? undefined });
        else if (code === "stock.receipt_draft_exists" && existing) resumed ??= existing;
        else if (code === "stock.receipt_draft_exists")
          messages.push({ file, message: "Outra pessoa já está conferindo esta nota." });
        else if (code === "stock.receipt_draft_limit") messages.push({ file, message: problemMessage(error) });
        else if (!first)
          first = {
            kind: "local",
            next: { draft: null, note, fromXml, values, saved: false, warnings, blocked: { status: "error", error } },
          };
        else messages.push({ file, message: `A conferência não foi guardada. ${problemMessage(error)}` });
      }
    }
    setFiles(messages);
    setDone(null);
    reloadDrafts();
    if (first?.kind === "stored") {
      setNotice(null);
      go(first.draft.id, "itens");
      return;
    }
    if (first) {
      setNotice(null);
      openLocal(first.next, "itens");
      return;
    }
    if (resumed) {
      setNotice("Esta nota já estava em conferência. Continue de onde parou.");
      go(resumed, "itens");
    }
  }

  // ---------------------------------------------------------------- o que aparece
  const current = wanted === LOCAL ? (opened?.local ? opened : null) : id && opened?.draft?.id === id ? opened : null;
  const others = (list ?? []).filter((d) => d.canResume && d.id !== current?.draft?.id);
  const messages = <FileMessages files={files} notice={notice} clear={() => (setFiles([]), setNotice(null))} />;
  if (current)
    return (
      <div className="space-y-3">
        {messages}
        <Conference
          key={current.key}
          opened={current}
          registry={registry}
          today={today}
          others={others.length}
          back={close}
          remember={(values) => {
            kept.current = values;
          }}
          onCreated={(draft) => {
            setOpened((old) => old && { ...old, draft: { id: draft.id, version: draft.version } });
            reloadDrafts();
          }}
          onLeave={(last) => {
            leaving.current = last;
            // A volta à mesma nota recomeça do que ficou guardado; a que não tem número na API, do que estava na tela.
            const values = kept.current;
            setOpened((old) => (old && !old.draft && values ? { ...old, values, saved: false } : old));
            void last.then(reloadDrafts);
          }}
          onDone={(result) => {
            drop(result.draftId);
            setDone(result);
            setOpened(null);
            setFiles([]);
            setNotice(null);
            go(undefined, undefined, true);
            reloadDrafts();
          }}
          onReload={() => {
            setOpened(null);
            setAttempt((n) => n + 1);
          }}
          onDiscard={async (draftId) => {
            if (draftId) await stock.discardReceiptDraft(draftId);
            drop(draftId);
            setOpened(null);
            setNotice("Conferência descartada. O estoque não mudou.");
            go(undefined, undefined, true);
            reloadDrafts();
          }}
        />
      </div>
    );
  if (id && stored.loading) return <Loading />;
  if (id && stored.data && stored.data.unitId !== unitId) return <OtherUnit unitId={stored.data.unitId} back={close} />;
  if (id && stored.error !== undefined) {
    const code = stored.error instanceof ProblemError ? stored.error.code : null;
    const closed = code === "resource.not_found";
    const denied = code === "access.forbidden" || code === "access.unit_not_allowed";
    return (
      <Message
        title={
          closed
            ? "Esta conferência não está mais aberta"
            : denied
              ? "Você não pode abrir esta conferência"
              : "Não foi possível abrir a conferência"
        }
        text={
          closed
            ? "A nota já deu entrada ou foi descartada."
            : denied
              ? "Quem começou a conferência, ou quem vê os custos do estoque, pode continuar."
              : `${problemMessage(stored.error)} O que foi preenchido continua guardado.`
        }
      >
        {!closed && !denied && <Button onClick={stored.reload}>Tentar de novo</Button>}
        <Button variant="outline" onClick={close}>
          Ver as notas em conferência
        </Button>
        {closed && (
          <Button asChild variant="outline">
            <Link href="/estoque/recebimentos">Ver recebimentos</Link>
          </Button>
        )}
      </Message>
    );
  }
  const unsaved = opened && !opened.draft && !opened.saved ? opened : null;
  return (
    <div className="space-y-4">
      {messages}
      {done && (
        <Finished
          done={done}
          next={others[0]}
          open={(draftId) => {
            setDone(null);
            go(draftId, "itens");
          }}
        />
      )}
      <header>
        <h1
          data-desk-title
          tabIndex={-1}
          className="text-xl font-bold tracking-tight text-primary outline-none sm:text-2xl"
        >
          Nova entrada
        </h1>
        <p className="text-sm text-muted-foreground">{unit.name} · o saldo só muda quando a entrada for confirmada</p>
      </header>
      <section aria-label="Enviar a nota" className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4">
        <NoteUpload stock={stock} onRead={receive} />
        <Button type="button" variant="outline" onClick={blank}>
          <PencilLine />
          Digitar a nota
        </Button>
      </section>
      <section aria-label="Notas em conferência" className="overflow-hidden rounded-xl border bg-card">
        <h2 className="border-b px-4 py-2.5 font-semibold">
          Notas em conferência{list?.length ? ` (${String(list.length)})` : ""}
        </h2>
        {drafts.error !== undefined && (
          <div className="p-4">
            <SupplyError error={drafts.error} reload={reloadDrafts} />
          </div>
        )}
        {!list && drafts.loading && (
          <p role="status" className="px-4 py-4 text-sm text-muted-foreground">
            Consultando as notas…
          </p>
        )}
        {unsaved && (
          <DraftRow
            title={`${unsaved.note ? `NF ${String(unsaved.note.number)}` : "Nota digitada"} · ainda não guardada`}
            detail="Está só nesta tela."
            action={
              <Button size="sm" onClick={() => go(LOCAL, unsaved.note ? "itens" : "nota")}>
                Continuar
              </Button>
            }
          />
        )}
        {list?.map((d) => (
          <DraftRow
            key={d.id}
            title={`${d.invoiceNumber === null ? "Nota sem número" : `NF ${String(d.invoiceNumber)}`}${d.supplierName ? ` · ${d.supplierName}` : ""}`}
            detail={`${itemsLeft(d)}${d.total ? ` · ${formatMoney(d.total)}` : ""} · ${d.updated.name ?? "Alguém"}, ${dateTime(d.updated.at, timezone)}`}
            action={
              d.canResume ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setDone(null);
                    go(d.id, "itens");
                  }}
                >
                  Continuar conferência
                </Button>
              ) : (
                <span className="text-sm text-muted-foreground">Com {d.started.name ?? "outra pessoa"}</span>
              )
            }
          />
        ))}
        {list?.length === 0 && !unsaved && (
          <p className="px-4 py-4 text-sm text-muted-foreground">Nenhuma nota esperando conferência.</p>
        )}
      </section>
    </div>
  );
}

function DraftRow({ title, detail, action }: { title: string; detail: string; action: ReactNode }) {
  return (
    <article className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3 last:border-b-0">
      <FileText className="size-5 shrink-0 text-primary" aria-hidden="true" />
      <div className="min-w-0 flex-1 basis-52 [overflow-wrap:anywhere]">
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="text-xs text-muted-foreground">{detail}</p>
      </div>
      {action}
    </article>
  );
}
function FileMessages({ files, notice, clear }: { files: FileNote[]; notice: string | null; clear: () => void }) {
  if (!files.length && !notice) return null;
  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-xl border border-info/40 bg-info-soft px-4 py-2.5 text-sm text-info"
    >
      <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
        {notice && <p>{notice}</p>}
        {files.map((f, i) => (
          <p key={i}>
            <strong>{f.file}</strong>: {f.message}{" "}
            {f.receiptId && (
              <Link className="font-medium underline" href={`/estoque/recebimentos/${f.receiptId}`}>
                Ver recebimento
              </Link>
            )}
          </p>
        ))}
      </div>
      <button
        type="button"
        aria-label="Fechar aviso"
        onClick={clear}
        className={`cursor-pointer rounded p-0.5 ${focusClass}`}
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
/** Só aparece depois da resposta do sistema: a entrada existe e o saldo já mudou. */
function Finished({ done, next, open }: { done: Done; next?: C.StockReceiptDraftSummary; open: (id: string) => void }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const note = done.number === null ? "A nota" : `A NF ${String(done.number)}`;
  const free = done.doses - done.held;
  return (
    <section
      aria-label="Resultado da entrada"
      className={`flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border p-4 ${done.duplicate ? "border-info/40 bg-info-soft" : "border-success/40 bg-success-soft"}`}
    >
      <CircleCheck className={`size-6 shrink-0 ${done.duplicate ? "text-info" : "text-success"}`} aria-hidden="true" />
      <div className="min-w-0 flex-1 basis-60 text-sm">
        <h2 ref={ref} tabIndex={-1} className="text-base font-semibold outline-none">
          {done.duplicate ? `${note} já tinha dado entrada` : "Entrada confirmada"}
        </h2>
        <p>
          {done.duplicate
            ? "Nada foi lançado de novo."
            : [
                done.doses > 0 && `${count(free, "dose", "doses")} no estoque`,
                done.held > 0 && `${count(done.held, "dose retida", "doses retidas")}`,
                done.consumables > 0 && count(done.consumables, "insumo", "insumos"),
              ]
                .filter(Boolean)
                .join(" · ") || "A nota foi registrada."}
        </p>
        {done.reservationsLater && <p>A agenda ainda vai reservar as doses dos agendamentos. Não repita a entrada.</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {done.receiptId && (
          <Button asChild variant="outline" size="sm">
            <Link href={`/estoque/recebimentos/${done.receiptId}`}>Ver recebimento</Link>
          </Button>
        )}
        {next ? (
          <Button size="sm" onClick={() => open(next.id)}>
            Conferir próxima nota
            <ArrowRight />
          </Button>
        ) : (
          <Button asChild size="sm">
            <Link href="/estoque">Ver o estoque</Link>
          </Button>
        )}
      </div>
    </section>
  );
}
function Loading() {
  return (
    <div role="status" className="space-y-3">
      <span className="sr-only">Abrindo a conferência</span>
      <div className="h-28 animate-pulse rounded-xl bg-muted motion-reduce:animate-none" />
      <div className="h-64 animate-pulse rounded-xl bg-muted motion-reduce:animate-none" />
    </div>
  );
}
function Message({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <section role="alert" className="flex flex-col items-center gap-3 rounded-xl border bg-card px-4 py-10 text-center">
      <h1 className="text-lg font-bold text-primary">{title}</h1>
      <p className="max-w-md text-sm text-muted-foreground">{text}</p>
      <div className="flex flex-wrap justify-center gap-2">{children}</div>
    </section>
  );
}
function OtherUnit({ unitId, back }: { unitId: string; back: () => void }) {
  const { session } = useStock();
  const { setActiveUnit, pending } = useActiveUnit();
  const name = session.units.find((u) => u.id === unitId)?.name;
  return (
    <Message
      title={name ? `Esta nota é de ${name}` : "Esta nota é de outra unidade"}
      text="A entrada é feita na unidade que recebeu a nota."
    >
      {name && (
        <Button disabled={pending} onClick={() => void setActiveUnit(unitId)}>
          Trocar para {name}
        </Button>
      )}
      <Button variant="outline" onClick={back}>
        Ver as notas em conferência
      </Button>
    </Message>
  );
}
