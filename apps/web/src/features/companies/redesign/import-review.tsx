"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChevronDown, CircleAlert, CircleCheck, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import * as C from "@sl/contracts";
import { RecordActions } from "@/components/ds/record-actions";
import { Button } from "@/components/ui/button";
import { Loading, plural, Problem, Segments } from "@/features/finance/workspace/ui";
import { SupplyError, useCommerce, useLoad } from "@/features/sales/shared";
import { useDraftGuard } from "@/features/sales/use-sale-draft";
import { ProblemError } from "@/lib/api/problem";
import { cn } from "cn";
import { CompaniesFrame } from "./frame";
import { ConfirmImport } from "./import-confirm";
import { ImportDocuments } from "./import-documents";
import { ImportDraft, READING_POLL, type DraftView } from "./import-draft";
import { fieldId, ReviewField, type ReviewTools } from "./import-field";
import { LinkReview } from "./import-link";
import { PriceReview } from "./import-prices";
import { DiscardDialog, ImportGate, ImportSteps, readingProgress, useLive } from "./import-start";
import { useContractItems } from "./items";
import { PdfViewer, type PdfTarget } from "./pdf-viewer";

const BACK = { path: "/empresas/importar", label: "Importações" };

export function ImportReview({ id }: { id: string }) {
  return (
    <ImportGate>
      <Open key={id} id={id} />
    </ImportGate>
  );
}
function Open({ id }: { id: string }) {
  const { companies } = useCommerce();
  const state = useLoad(
    useCallback(async () => new ImportDraft(companies, await companies.contractImport(id)), [companies, id]),
  );
  if (!state.data)
    return (
      <CompaniesFrame title="Conferir contrato" back={BACK} toggle={false}>
        <Problem state={state} />
        {!state.error && <Loading />}
      </CompaniesFrame>
    );
  return <Review draft={state.data} />;
}

type GroupKey = C.ImportFieldGroup | "link" | "documents";

function Review({ draft }: { draft: ImportDraft }) {
  const router = useRouter();
  const { companies, session } = useCommerce();
  const view = useSyncExternalStore(draft.subscribe, draft.snapshot, draft.snapshot);
  const d = view.data;
  const people = useLoad(useCallback(async () => (await companies.responsibles()).items, [companies]));
  const items = useContractItems();
  const [pendingOnly, setPendingOnly] = useState(false);
  const [side, setSide] = useState<"form" | "pdf">("form");
  const [closed, setClosed] = useState<ReadonlySet<GroupKey>>(new Set());
  const [task, setTask] = useState<"confirm" | "discard" | null>(null);
  const [documentId, setDocumentId] = useState<string | null>(null);
  const [target, setTarget] = useState<PdfTarget | null>(null);
  const reading = d.documents.some((x) => x.status === "queued" || x.status === "reading");

  useEffect(() => {
    if (!reading) return;
    const timer = setInterval(() => void draft.refresh().catch(() => undefined), READING_POLL);
    return () => clearInterval(timer);
  }, [reading, draft]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (draft.dirty) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      void draft.close().then((saved) => {
        if (!saved) toast.error("As últimas correções da importação não foram gravadas. Abra e confira de novo.");
      });
    };
  }, [draft]);
  // O que está na fila é gravado ao sair. O recusado, ou que não gravou, se perde: aí a tela pergunta.
  useDraftGuard(
    view.state === "failed" && draft.dirty,
    false,
    "Há correções que não foram gravadas. Sair e perder essas correções?",
  );
  const live = useLive();

  const names = useMemo(
    () =>
      Object.fromEntries([
        ...session.units.map((u) => [u.id, u.name] as const),
        ...(people.data ?? []).map((p) => [p.userId, p.name] as const),
      ]),
    [session, people.data],
  );
  const show = useCallback((source: C.ImportSource, open: boolean) => {
    setDocumentId(source.documentId);
    setTarget((t) =>
      !open && t?.page === source.page && t.boxes === source.boxes ? t : { page: source.page, boxes: source.boxes },
    );
    if (open) setSide("pdf");
  }, []);
  const tools: ReviewTools = {
    names,
    units: session.units,
    people: people.data ?? [],
    change: draft.change,
    reset: (key) => draft.apply({ reset: [key] }),
    show,
  };

  if (d.status === "confirmed" || d.status === "discarded")
    return (
      <CompaniesFrame title={d.title} back={BACK} toggle={false}>
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 text-sm">
          <p className="min-w-0 flex-1 basis-64">
            {d.status === "confirmed"
              ? "Esta importação já foi confirmada. Os documentos e o resultado estão na ficha do contrato."
              : "Esta importação foi descartada. Você pode importar o mesmo PDF de novo."}
          </p>
          <Button asChild>
            <Link href={d.result ? `/empresas/contratos/${d.result.contractId}` : "/empresas/importar"}>
              {d.result ? `Abrir contrato nº ${d.result.contractNumber}` : "Importar contrato"}
            </Link>
          </Button>
        </div>
      </CompaniesFrame>
    );

  const go = (to: string) => {
    const [kind, ...rest] = to.split(":");
    const key = rest.join(":");
    const group: GroupKey =
      kind === "field"
        ? C.importFieldInfo(key as C.ImportFieldKey).group
        : kind === "price" || kind === "prices"
          ? "prices"
          : kind === "link"
            ? "link"
            : kind === "reading"
              ? "documents"
              : "contract";
    setTask(null);
    setSide("form");
    setPendingOnly(false);
    setClosed((c) => new Set([...c].filter((g) => g !== group)));
    // A janela devolve o foco ao botão ao fechar: o salto espera por ela.
    setTimeout(() => {
      const el = document.getElementById(key ? fieldId(key) : fieldId(group));
      el?.scrollIntoView({ block: "center" });
      el?.focus({ preventScroll: true });
    }, 60);
  };
  const save = async () => {
    if (await draft.flush()) toast.success("Rascunho salvo. Você pode continuar depois em Importações.");
  };
  const review = async () => {
    if (await draft.flush()) setTask("confirm");
  };
  const confirm = async () => {
    try {
      const done = await companies.confirmImport(d.id, { version: draft.snapshot().data.version });
      toast.success(
        done.kind === "amendment" ? "Aditivo lançado, esperando aprovação." : "Contrato criado como rascunho.",
      );
      if (live.current) router.replace(`/empresas/contratos/${done.result!.contractId}`);
    } catch (error) {
      // O que mudou no servidor desde a última gravação aparece na própria janela.
      if (
        error instanceof ProblemError &&
        ["resource.version_conflict", "contract_import.incomplete", "contract_import.closed"].includes(error.code)
      )
        await draft.refresh();
      throw error;
    }
  };

  const doc = d.documents.find((x) => x.id === documentId) ?? d.documents[0];
  const group = (key: C.ImportFieldGroup) => d.fields.filter((f) => C.importFieldInfo(f.key).group === key);
  const toggle = (key: GroupKey) => (open: boolean) =>
    setClosed((c) => {
      const next = new Set(c);
      if (open) next.delete(key);
      else next.add(key);
      return next;
    });
  const waiting = (f: C.ImportField) => (f.review && view.fields[f.key] === undefined) || !!view.refused[f.key];
  const fieldsOf = (key: C.ImportFieldGroup) => (
    <FieldGroup fields={group(key)} view={view} pendingOnly={pendingOnly} waiting={waiting} tools={tools} />
  );
  const linkPending = d.blockers.some((b) => b.target === "link");
  const served = (view.fields.unitIds ?? d.fields.find((f) => f.key === "unitIds")?.value ?? "")?.split(",") ?? [];
  const pricePending = d.prices.filter(
    (p) => (p.review && !p.removed && !view.prices[p.id]) || !!view.refusedPrices[p.id],
  ).length;
  const count = (key: C.ImportFieldGroup) => group(key).filter(waiting).length + (key === "prices" ? pricePending : 0);
  const sections: { key: GroupKey; title: string; pending: number; body: ReactNode }[] = [
    {
      key: "documents",
      title: "Documentos",
      pending: d.documents.filter((x) => x.problem).length + d.missingAnnexes.length,
      body: (
        <ImportDocuments
          data={d}
          onKind={(id, kind) => draft.apply({ documentKinds: { [id]: kind } })}
          onAttach={draft.attach}
          onReread={() => draft.run((api, now) => api.rereadImport(now.id, { version: now.version }))}
          onRemove={(id) => draft.run((api, now) => api.removeImportDocument(now.id, id, { version: now.version }))}
        />
      ),
    },
    {
      key: "link",
      title: d.kind === "amendment" ? "Contrato do aditivo" : "Vínculo",
      pending: linkPending ? 1 : 0,
      body: <LinkReview data={d} onApply={draft.apply} show={show} />,
    },
    ...(["company", "contract", "commercial"] as const)
      .filter((key) => group(key).length > 0 && !(key === "company" && d.kind === "amendment"))
      .map((key) => ({
        key,
        title: C.IMPORT_FIELD_GROUP_LABELS[key],
        pending: count(key),
        body: fieldsOf(key),
      })),
    {
      key: "prices",
      title: C.IMPORT_FIELD_GROUP_LABELS.prices,
      pending: count("prices"),
      body: (
        <div className="space-y-5">
          {fieldsOf("prices")}
          <Problem state={items} />
          <PriceReview
            rows={d.prices}
            local={view.prices}
            refused={view.refusedPrices}
            amendment={d.kind === "amendment"}
            units={session.units.filter((u) => served.includes(u.id))}
            items={items.data ?? []}
            pendingOnly={pendingOnly}
            onChange={draft.changePrice}
            onReset={(id) => draft.apply({ resetPrices: [id] })}
            show={show}
          />
        </div>
      ),
    },
  ];
  const shown = pendingOnly ? sections.filter((s) => s.pending > 0) : sections;
  const total = sections.reduce((n, s) => n + s.pending, 0);
  return (
    <CompaniesFrame
      title={d.title}
      back={BACK}
      description={
        <span role="status">
          {reading
            ? `${readingProgress(d.documents)}. Você pode sair e voltar depois.`
            : C.importSummaryLabel(d.summary)}
        </span>
      }
      action={
        <RecordActions
          label={d.title}
          items={[
            { key: "discard", label: "Descartar importação", tone: "danger", onSelect: () => setTask("discard") },
          ]}
        />
      }
      toggle={false}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <ImportSteps at={reading ? 0 : 1} />
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex min-h-9 items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={pendingOnly}
              onChange={(e) => setPendingOnly(e.target.checked)}
            />
            Ver apenas pendências ({total})
          </label>
          <div className="@4xl:hidden">
            <Segments
              label="O que mostrar"
              value={side}
              options={[
                ["form", "Dados"],
                ["pdf", "PDF"],
              ]}
              onChange={setSide}
            />
          </div>
        </div>
      </div>
      {view.changedElsewhere && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border bg-info-soft px-4 py-2.5 text-sm text-info"
        >
          <span className="min-w-0 flex-1 basis-56">
            Outra pessoa também mudou esta conferência. As suas correções foram mantidas; confira os campos de novo.
          </span>
          <Button size="sm" variant="ghost" className="h-9" onClick={draft.acknowledge}>
            Entendi
          </Button>
        </div>
      )}
      <Problem state={people} />
      <div className="grid items-start gap-4 @4xl:grid-cols-2">
        <div className={cn("min-w-0 @4xl:sticky @4xl:top-24 @4xl:block", side === "form" && "hidden")}>
          {d.documents.length > 1 && (
            <div role="group" aria-label="Documento à vista" className="mb-2 flex gap-1.5 overflow-x-auto pb-1">
              {d.documents.map((x) => (
                <button
                  key={x.id}
                  type="button"
                  aria-pressed={x.id === doc?.id}
                  onClick={() => {
                    setDocumentId(x.id);
                    setTarget(null);
                  }}
                  className={cn(
                    "h-9 max-w-48 shrink-0 truncate rounded-lg border bg-card px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    x.id === doc?.id ? "border-primary font-semibold ring-1 ring-primary" : "text-muted-foreground",
                  )}
                >
                  {x.fileName}
                </button>
              ))}
            </div>
          )}
          {doc && <DocumentPane key={doc.id} document={doc} target={target} />}
        </div>
        <div className={cn("min-w-0 space-y-3 @4xl:block", side === "pdf" && "hidden")}>
          {shown.map((s) => (
            <Section
              key={s.key}
              id={fieldId(s.key)}
              title={s.title}
              pending={s.pending}
              open={!closed.has(s.key)}
              onToggle={toggle(s.key)}
            >
              {s.body}
            </Section>
          ))}
          {shown.length === 0 && (
            <p className="flex items-center gap-2 rounded-xl border bg-card p-4 text-sm font-medium text-success">
              <CircleCheck className="size-5" aria-hidden="true" />
              Nenhuma pendência. Já pode confirmar o cadastro.
            </p>
          )}
        </div>
      </div>
      <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-t-xl border bg-card/95 px-4 py-3 shadow-[0_-4px_16px_rgb(0_0_0/0.06)] backdrop-blur-sm">
        <SaveState view={view} onRetry={() => void draft.flush()} />
        <div className="flex flex-1 justify-end gap-2 sm:flex-none">
          <Button variant="outline" className="flex-1 bg-card sm:flex-none" onClick={() => void save()}>
            Salvar rascunho
          </Button>
          <Button className="flex-1 sm:flex-none" disabled={reading} onClick={() => void review()}>
            Confirmar cadastro
          </Button>
        </div>
      </div>
      {task === "confirm" && (
        <ConfirmImport data={d} names={names} onClose={() => setTask(null)} onGo={go} onConfirm={confirm} />
      )}
      {task === "discard" && (
        <DiscardDialog item={d} onClose={() => setTask(null)} onDone={() => router.replace("/empresas/importar")} />
      )}
    </CompaniesFrame>
  );
}

function DocumentPane({ document: d, target }: { document: C.ContractDocument; target: PdfTarget | null }) {
  const { companies } = useCommerce();
  return (
    <PdfViewer
      className="h-[calc(100dvh-13rem)] min-h-96 @4xl:h-[calc(100dvh-12rem)]"
      name={d.fileName}
      target={target}
      load={useCallback(() => companies.documentFile(d.id), [companies, d.id])}
    />
  );
}

/** Um grupo da conferência. Fechado, continua dizendo quantas pendências tem. */
function Section({
  id,
  title,
  pending,
  open,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  pending: number;
  open: boolean;
  onToggle: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="@container rounded-xl border bg-card">
      <h2>
        <button
          id={id}
          type="button"
          aria-expanded={open}
          onClick={() => onToggle(!open)}
          className="flex min-h-12 w-full items-center gap-3 rounded-xl px-4 text-left text-base font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="min-w-0 flex-1">{title}</span>
          {pending > 0 && (
            <span className="rounded bg-warning-soft px-2 py-0.5 text-xs font-semibold text-warning">
              {pending} para revisar
            </span>
          )}
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </button>
      </h2>
      {open && <div className="border-t p-4">{children}</div>}
    </section>
  );
}

/** Os campos com valor ou com dúvida; os que o contrato não traz ficam atrás de um botão. */
function FieldGroup({
  fields,
  view,
  pendingOnly,
  waiting,
  tools,
}: {
  fields: readonly C.ImportField[];
  view: DraftView;
  pendingOnly: boolean;
  waiting: (f: C.ImportField) => boolean;
  tools: ReviewTools;
}) {
  const [all, setAll] = useState(false);
  // O campo preenchido agora não some nem muda de lugar enquanto a tela está aberta.
  const [first] = useState(() => new Set(fields.filter((f) => f.value === null && !f.review).map((f) => f.key)));
  const empty = (f: C.ImportField) => f.value === null && !f.review && view.fields[f.key] === undefined;
  const hidden = fields.filter((f) => empty(f) && !all);
  const visible = pendingOnly ? fields.filter(waiting) : fields.filter((f) => all || !empty(f) || !first.has(f.key));
  const rest = hidden.filter((f) => first.has(f.key)).length;
  if (!fields.length || (pendingOnly && !visible.length)) return null;
  return (
    <div className="space-y-4">
      <div className="grid gap-x-7 gap-y-6 @md:grid-cols-2">
        {visible.map((f) => (
          <ReviewField
            key={f.key}
            field={f}
            local={view.fields[f.key]}
            refused={view.refused[f.key]}
            conflict={view.data.conflicts.find((c) => c.key === f.key)}
            tools={tools}
          />
        ))}
      </div>
      {!pendingOnly && (rest > 0 || all) && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-9 px-2"
          aria-expanded={all}
          onClick={() => setAll((v) => !v)}
        >
          {all
            ? "Esconder os campos em branco"
            : `Mostrar ${plural(rest, "campo não localizado", "campos não localizados")}`}
        </Button>
      )}
    </div>
  );
}

function SaveState({ view, onRetry }: { view: DraftView; onRetry: () => void }) {
  const refused = Object.keys(view.refused).length;
  if (view.error)
    return (
      <div className="min-w-0 flex-1 basis-64">
        <SupplyError error={view.error} reload={onRetry} />
      </div>
    );
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      {refused > 0 ? (
        <>
          <CircleAlert className="size-4 text-danger" aria-hidden="true" />
          <span className="text-danger">{plural(refused, "campo precisa", "campos precisam")} de correção</span>
        </>
      ) : view.state === "saved" ? (
        <>
          <CircleCheck className="size-4 text-success" aria-hidden="true" />
          Tudo salvo
        </>
      ) : (
        <>
          <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          Salvando…
        </>
      )}
    </p>
  );
}
