"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, CircleCheck, FileText, PencilLine, X } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { idempotencyKey } from "@/lib/api/idempotency";
import { ProblemError, problemMessage } from "@/lib/api/problem";
import { formatMoney, StockPage, SupplyError, dateTime, useLoad, useStock } from "../shared";
import { count, focusClass } from "../center/common";
import { useStockLocation, validId } from "../center/url";
import { useActiveUnit } from "@/lib/session/session-provider";
import { ReceiptFormPage } from "../receipt-form";
import { useWorkspace } from "../workspace/rollout";
import { Bench } from "./bench/bench";
import { Proof } from "./bench/proof";
import { Conference, itemsLeft } from "./conference";
import type { Done, Opened } from "./use-conference";
import { blankReceipt, draftForm, valuesFromDraft, valuesFromNote, type ReceiptValues } from "./form";
import { linesOf, progressOf } from "./model";
import { NoteUpload, type ReadNote } from "./note-upload";
import { dataOf, useRegistry } from "./registry";
import { forget, keep, useUnsaved, type Unsaved } from "./unsaved";

/** O endereço da nota que ainda não tem número na API: a digitada ou a que não deu para guardar. */
const LOCAL = "nova";
const ALREADY_OPEN = "Esta nota já estava em conferência. Ela continua na lista.";

export function NewEntryPage() {
  const view = useWorkspace();
  if (!view.redesign) return <ReceiptFormPage />;
  return (
    <StockPage title={view.receiving ? "Recebimento de vacinas" : "Nova entrada"} permission="stock.receive" ownHeading>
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
  const { receiving } = useWorkspace();
  const Screen = receiving ? Bench : Conference;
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
  const kept = useRef<ReceiptValues | null>(null);
  // O último envio de quem saiu de uma conferência: a lista e a nota só são lidas depois dele.
  const leaving = useRef<Promise<unknown>>(Promise.resolve());
  // O que a API não conseguiu guardar continua nesta aba, à espera de quem o abra de novo.
  const ownerOf = (unit: string) => [session.tenant.id, session.user.id, unit].join(":");
  const unsaved = useUnsaved(ownerOf(unitId));
  const showing = useRef<string | null>(null);
  /** Encerrada de propósito (entrada, descarte, versão mais nova): o que ficou nela não volta. */
  const finished = useRef<string | null>(null);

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
  // Parte desta conferência ficou só nesta aba: ela volta dali, com a versão de antes. Se outra tela salvou no meio, a
  // pessoa é avisada e escolhe.
  const left = missing ? unsaved.find((u) => u.key === id) : undefined;
  const stored = useLoad(
    useCallback(async () => {
      void attempt;
      if (!missing || left || !id) return null;
      await leaving.current;
      return stock.receiptDraft(id);
    }, [stock, id, missing, left, attempt]),
  );
  const otherUnit = !!id && !!stored.data && stored.data.unitId !== unitId;
  // Saiu desta nota: ao voltar, ela é lida de novo do que ficou guardado.
  if (opened?.draft && wanted !== opened.draft.id && wanted !== LOCAL) setOpened(null);
  if (left) setOpened({ ...left.opened, key: `retomada-${left.key}-${String(attempt)}`, local: false });
  const openedKey = opened?.key;
  const openedId = opened?.draft?.id;
  useEffect(() => {
    // Aberta de novo: quem cuida do que falta guardar volta a ser a conferência.
    if (openedKey) forget(openedKey);
    if (openedId) forget(openedId);
  }, [openedKey, openedId]);
  // A nota pedida no endereço chegou: vira a conferência aberta (padrão de ajuste durante a renderização).
  if (missing && !left && stored.data?.id === id && stored.data.unitId === unitId) {
    const d = stored.data;
    setOpened({
      key: `guardada-${d.id}-${String(d.version)}-${String(attempt)}`,
      local: false,
      draft: { id: d.id, version: d.version },
      note: d.source as C.NfeDraft | null,
      fromXml: d.fromXml,
      values: valuesFromDraft(unitId, d.form),
      saved: true,
      savedAt: d.updated.at,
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
  const newKey = () => `conferencia-${idempotencyKey()}`;
  function openLocal(next: LocalNote, passo: string, key = newKey()) {
    kept.current = next.values;
    setDone(null);
    setOpened({ ...next, local: true, key });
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
    let resumed: { id: string; file: string } | null = null;
    for (const { file, note, fromXml, warnings } of notes) {
      const values = valuesFromNote(blankReceipt(unitId, unit.legalEntityCnpj), note, products, fromXml);
      const lines = linesOf(values, {
        source: note,
        products,
        consumables: dataOf(registry.consumables),
        orders: [],
        today,
        byItem: receiving,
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
        else if (code === "stock.receipt_draft_exists" && existing) {
          if (resumed) messages.push({ file, message: ALREADY_OPEN });
          else resumed = { id: existing, file };
        } else if (code === "stock.receipt_draft_exists")
          messages.push({ file, message: "Outra pessoa já está com esta nota em conferência." });
        else if (code === "stock.receipt_draft_limit") messages.push({ file, message: problemMessage(error) });
        else {
          const next: LocalNote = {
            draft: null,
            note,
            fromXml,
            values,
            saved: false,
            warnings,
            blocked: { status: "error", error },
          };
          if (!first) first = { kind: "local", next };
          else {
            keep({ owner: ownerOf(unitId), key: newKey(), opened: next });
            messages.push({
              file,
              message: `Lida, mas ainda não guardada: está só nesta aba. ${problemMessage(error)}`,
            });
          }
        }
      }
    }
    if (first && resumed) messages.push({ file: resumed.file, message: ALREADY_OPEN });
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
      go(resumed.id, "itens");
    }
  }

  // ---------------------------------------------------------------- o que aparece
  const current = wanted === LOCAL ? (opened?.local ? opened : null) : id && opened?.draft?.id === id ? opened : null;
  const currentKey = current?.key ?? null;
  useEffect(() => {
    showing.current = currentKey;
    return () => {
      showing.current = null;
    };
  }, [currentKey]);
  const others = (list ?? []).filter((d) => d.canResume && d.id !== current?.draft?.id);
  const messages = <FileMessages files={files} notice={notice} clear={() => (setFiles([]), setNotice(null))} />;
  if (current)
    return (
      <div className="space-y-3">
        {messages}
        <Screen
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
            setOpened((old) =>
              old?.key === current.key ? { ...old, draft: { id: draft.id, version: draft.version } } : old,
            );
            reloadDrafts();
          }}
          onLeave={(last) => {
            const { key } = current;
            const values = kept.current ?? current.values;
            const gone = () => showing.current !== key;
            // Depois dos efeitos desta troca de tela: a nota sem número na API também recomeça do que ficou guardado.
            void Promise.resolve().then(() => gone() && setOpened((old) => (old?.key === key ? null : old)));
            leaving.current = last.then((unsent) => {
              if (unsent && gone() && finished.current !== key)
                keep({
                  owner: ownerOf(values.unitId),
                  key: unsent.id ?? key,
                  opened: {
                    ...current,
                    draft: unsent.id === null ? null : { id: unsent.id, version: unsent.version! },
                    values,
                    saved: false,
                    unsent,
                  },
                });
              reloadDrafts();
            });
          }}
          onDone={(result) => {
            finished.current = current.key;
            drop(result.draftId);
            setDone(result);
            setOpened(null);
            setFiles([]);
            setNotice(null);
            go(undefined, undefined, true);
            reloadDrafts();
          }}
          onReload={() => {
            finished.current = current.key;
            setOpened(null);
            setAttempt((n) => n + 1);
          }}
          onDiscard={async (saved) => {
            if (saved)
              await stock.discardReceiptDraft(saved.id, saved.version).catch((error: unknown) => {
                // Já não estava mais guardada: é o que a pessoa queria.
                if (!(error instanceof ProblemError) || error.code !== "resource.not_found") throw error;
              });
            finished.current = current.key;
            drop(saved?.id ?? null);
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
  // As que só existem nesta aba e, quando a lista não chega, também as que a lista mostraria com o aviso.
  const local = unsaved.filter(
    (u) => !u.opened.draft || (list ? !list.some((d) => d.id === u.key) : drafts.error !== undefined),
  );
  return (
    <div className="space-y-4">
      {messages}
      {done?.receipt && receiving && (
        <Proof
          receipt={done.receipt}
          done={done}
          next={
            others[0]
              ? () => {
                  setDone(null);
                  go(others[0]!.id, "itens");
                }
              : null
          }
        />
      )}
      {done && !(done.receipt && receiving) && (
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
          {receiving ? "Recebimento de vacinas" : "Nova entrada"}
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
        {local.map((u) => (
          <DraftRow
            key={u.key}
            title={`${numberOf(u) ? `NF ${String(numberOf(u))}` : "Nota digitada"} · ainda não guardada`}
            detail="Está só nesta aba do navegador. Abra para guardar de novo."
            action={
              <Button
                size="sm"
                onClick={() => {
                  const passo = u.opened.note ? "itens" : "nota";
                  if (!u.opened.draft) return openLocal(u.opened, passo, u.key);
                  setDone(null);
                  go(u.key, passo);
                }}
              >
                Continuar
              </Button>
            }
          />
        ))}
        {list?.map((d) => (
          <DraftRow
            key={d.id}
            title={`${d.invoiceNumber === null ? "Nota sem número" : `NF ${String(d.invoiceNumber)}`}${d.supplierName ? ` · ${d.supplierName}` : ""}`}
            warning={unsaved.some((u) => u.key === d.id) ? "Parte ainda não guardada: está só nesta aba." : undefined}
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
                  {receiving ? "Retomar conferência" : "Continuar conferência"}
                </Button>
              ) : (
                <span className="text-sm text-muted-foreground">Com {d.started.name ?? "outra pessoa"}</span>
              )
            }
          />
        ))}
        {list?.length === 0 && !local.length && (
          <p className="px-4 py-4 text-sm text-muted-foreground">Nenhuma nota esperando conferência.</p>
        )}
      </section>
    </div>
  );
}

const numberOf = (u: Unsaved) => u.opened.values.invoice.number ?? u.opened.note?.number;

function DraftRow({
  title,
  detail,
  warning,
  action,
}: {
  title: string;
  detail: string;
  warning?: string;
  action: ReactNode;
}) {
  return (
    <article className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3 last:border-b-0">
      <FileText className="size-5 shrink-0 text-primary" aria-hidden="true" />
      <div className="min-w-0 flex-1 basis-52 [overflow-wrap:anywhere]">
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="text-xs text-muted-foreground">{detail}</p>
        {warning && <p className="text-xs font-medium text-warning">{warning}</p>}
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
                free > 0 && `${count(free, "dose liberada", "doses liberadas")}`,
                done.held > 0 && `${count(done.held, "dose bloqueada", "doses bloqueadas")}`,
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
