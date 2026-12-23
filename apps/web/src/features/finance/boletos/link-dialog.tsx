"use client";
import { ArrowRightIcon, Trash2Icon } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Modal, Notice, SupplyError, useCommerce } from "@/features/sales/shared";
import { useSession } from "@/lib/session/session-provider";
import { createBoletosData } from "../boletos-data";
import { emptyFinanceDraft, matchSupplier, withParcels } from "../document-reading-data";
import { DocumentPreview } from "../documents/preview";
import { ReviewPanes, type ReviewTab } from "../documents/review-panes";
import { unitToday } from "../shared";
import { TitleForm, type FinanceOptions } from "../title-form";
import { Details, Money } from "../workspace/ui";
import { GroupCard, LinkOutcome, UnassignedCard } from "./groups";
import { BoletoFiles, CodeEntry, NO_ENTRY } from "./intake";
import { BoletoRowItem } from "./rows";
import { boletos, obligationName, parcels, toObligation } from "./text";
import { useSteadyDraft } from "./steady";
import { newRow, useBoletoDraft } from "./use-draft";

export interface BoletoLinkDialogProps {
  unitId: string;
  options?: FinanceOptions;
  /** A conta de onde a vinculação foi aberta. */
  targetId?: string | null;
  /** Retomar uma conferência guardada. */
  draftId?: string | null;
  /** Arquivos já escolhidos: a leitura começa ao abrir. */
  initialFiles?: readonly File[];
  /** O que "Ler documento" já leu deste arquivo: preenche a despesa nova, se ela for mesmo nova. */
  seed?: C.FinanceTitleDocumentDraft;
  onClose: () => void;
  /** Algo mudou (uma conta ou a conferência): a tela de trás recarrega. A janela continua aberta com o resultado. */
  onChange: () => void;
  /** Os boletos entraram na nota. */
  onLinked?: () => void;
}

/** O que falta para vincular, em ordem, e a linha que resolve. */
interface Missing {
  readonly text: string;
  readonly rowId: string | null;
}
const open = (i: C.BoletoIssue) => i.level === "block" || (i.level === "confirm" && !i.acknowledged);
/** Leva o foco para o resultado quando ele aparece: o botão que a pessoa apertou saiu da tela. */
const focusNow = (el: HTMLElement | null) => el?.focus();

/**
 * (ADR-0071) Vincular boletos à nota que já está em Contas a pagar: o documento de um lado, os boletos e a nota do outro, e
 * uma confirmação só. Tudo fica guardado enquanto a pessoa confere; nenhuma conta muda antes de "Vincular".
 */
export function BoletoLinkDialog({
  unitId,
  options,
  targetId = null,
  draftId = null,
  initialFiles,
  seed,
  onClose,
  onChange,
  onLinked,
}: BoletoLinkDialogProps) {
  const session = useSession();
  const { timezone } = useCommerce();
  const data = useMemo(() => createBoletosData(session), [session]);
  const today = unitToday(session.units.find((u) => u.id === unitId)?.timezone ?? timezone);
  const state = useBoletoDraft(data, { unitId, targetId, draftId }, today);
  const { draft, values } = state;
  const [step, setStep] = useState<"work" | "expense" | "done">("work");
  /** Os boletos da despesa nova, enquanto ela é cadastrada, e o que "Ler documento" leu do arquivo deles. */
  const [expense, setExpense] = useState<{
    readonly rowIds: readonly string[];
    readonly seed?: C.FinanceTitleDocumentDraft;
  }>({ rowIds: [] });
  const [editing, setEditing] = useState<readonly string[]>([]);
  const [selected, setSelected] = useState<{ readonly rowId: string | null; readonly fileId: string }>();
  const [tab, setTab] = useState<ReviewTab>("data");
  const [busy, setBusy] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  /** A pessoa pediu para sair com algo pela metade. */
  const [leaving, setLeaving] = useState<"reading" | "unsaved">();
  /** O que está escrito no campo da linha digitável: a janela muda de forma e o texto continua. */
  const [entry, setEntry] = useState(NO_ENTRY);
  const entryId = useId();
  const [adding, setAdding] = useState<boolean>();
  const [linked, setLinked] = useState<readonly C.BoletoLinkOutcome[]>([]);
  const { addFiles } = state;

  const started = useRef(false);
  useEffect(() => {
    if (!initialFiles?.length || started.current) return;
    started.current = true;
    void addFiles(initialFiles);
  }, [initialFiles, addFiles]);

  const rows = values?.rows ?? [];
  const planned = new Map(draft?.rows.map((r) => [r.id, r]));
  const numbers = new Map(rows.map((r, i) => [r.id, i + 1]));
  const files = draft?.files ?? [];
  const working = rows.length > 0 || files.length > 0;
  const shownFile = files.find((f) => f.id === selected?.fileId) ?? files[0];
  const shownRow = rows.find((r) => r.id === selected?.rowId);
  const shownPage = shownRow?.fileId === shownFile?.id ? (shownRow?.page ?? null) : null;

  // Enquanto a pessoa digita num boleto, ele não troca de lugar na tela.
  const steady = useSteadyDraft(draft);
  const groups = steady.draft?.groups ?? [];
  const unassigned = steady.draft?.unassigned ?? [];
  const ready = groups.filter((g) => g.state === "ready");
  const readyRows = ready.reduce((n, g) => n + g.rowIds.length, 0);
  const missing = steady.draft ? missingOf(steady.draft, numbers) : [];
  const blocked = state.stale || busy || !!state.progress || steady.held;

  const focusRow = (id: string) => {
    setTab("data");
    // A aba "Dados" precisa estar à vista antes de o foco ir para a linha.
    requestAnimationFrame(() => document.getElementById(`boleto-${id}`)?.focus());
  };
  const later = async () => {
    if (state.progress) {
      setLeaving("reading");
      return;
    }
    // Guarda o que falta e só então fecha; se não guardar, a pessoa decide.
    try {
      if (state.stale) await state.save();
      onClose();
    } catch {
      setLeaving("unsaved");
    }
  };
  /** A despesa nova já nasce com os boletos: vincular guarda o arquivo e a origem de cada um nela, sem outro passo. */
  const linkCreated = async (titleId: string) => {
    onChange();
    setStep("work");
    await state.assign(expense.rowIds, titleId);
    const next = await state.save().catch(() => undefined);
    if (next?.groups.some((g) => g.target.id === titleId && g.state === "ready")) await link([titleId]);
  };
  const link = async (targetIds: readonly string[]) => {
    setBusy(true);
    state.setError(undefined);
    try {
      const before = new Set(draft?.outcomes.map((o) => o.operationId));
      const next = await state.confirm(targetIds);
      setLinked(next.outcomes.filter((o) => !before.has(o.operationId)));
      setStep("done");
      onLinked?.();
      onChange();
    } catch (e) {
      state.setError(e);
    } finally {
      setBusy(false);
    }
  };

  const row = (id: string, assigned: boolean) => {
    const value = rows.find((r) => r.id === id);
    if (!value) return null;
    const file = files.find((f) => f.id === value.fileId);
    return (
      <BoletoRowItem
        key={id}
        row={planned.get(id)}
        values={value}
        number={numbers.get(id)!}
        total={rows.length}
        assigned={assigned}
        pageOf={files.length > 1 ? (file?.fileName ?? null) : null}
        selected={selected?.rowId === id}
        editing={editing.includes(id)}
        stale={state.stale}
        onPatch={(patch, now) => void state.patchRow(id, patch, now)}
        onView={
          file
            ? () => {
                setSelected({ rowId: id, fileId: file.id });
                setTab("document");
              }
            : undefined
        }
        onEdit={() => setEditing((old) => (old.includes(id) ? old.filter((e) => e !== id) : [...old, id]))}
        onRemove={() => void state.removeRow(id)}
      />
    );
  };
  const placed = new Set([...groups, ...unassigned].flatMap((g) => g.rowIds));
  const rest = rows.filter((r) => !placed.has(r.id));
  const already = rest.filter((r) => planned.get(r.id)?.state === "linked");
  const others = rest.filter((r) => !already.includes(r));
  const addOpen = adding ?? rows.length === 0;

  const add = (
    <div className="space-y-5">
      <BoletoFiles busy={!!state.progress} compact={working} onFiles={(chosen) => void addFiles(chosen)} />
      <div className="grid gap-5 sm:grid-cols-2">
        <CodeEntry
          id={entryId}
          entry={entry}
          onEntry={setEntry}
          today={today}
          busy={!!state.progress}
          onAdd={(added, wrong) => {
            for (const r of added) void state.addRow(r);
            // A linha que não confere continua à vista, com o aviso e o cursor nela.
            if (wrong) {
              setAdding(true);
              requestAnimationFrame(() => document.getElementById(entryId)?.focus());
            } else if (added[0]) focusRow(added[0].id);
          }}
        />
        <div className="space-y-2">
          <p className="text-sm font-medium">Sem o código em mãos?</p>
          <p className="text-xs text-muted-foreground">Preencha o vencimento e o valor que estão no papel.</p>
          <Button
            type="button"
            variant="outline"
            disabled={!!state.progress}
            onClick={() => {
              const manual = newRow({ fileId: shownFile?.id ?? null, page: null });
              setEditing((old) => [...old, manual.id]);
              void state.addRow(manual);
              focusRow(manual.id);
            }}
          >
            Preencher à mão
          </Button>
        </div>
      </div>
    </div>
  );
  const notices = (
    <>
      <p role="status" className="text-sm empty:hidden">
        {state.progress && `${state.progress}…`}
      </p>
      {state.notices.length > 0 && (
        <ul className="space-y-1 rounded-lg bg-warning-soft px-3 py-2 text-sm break-words">
          {state.notices.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      <SupplyError
        error={state.error}
        reload={state.stale || (!draft && !draftId) ? undefined : () => void state.retry()}
      />
      {!!state.error && state.stale && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <p>O que você preencheu continua aqui, mas ainda não foi guardado.</p>
          <Button type="button" variant="outline" onClick={() => void state.retry()}>
            Tentar de novo
          </Button>
        </div>
      )}
    </>
  );

  const review = (
    // O rodapé fica preso embaixo: o campo com o foco para acima dele.
    <div
      className="space-y-5 [&_:is(input,textarea,button,summary,[tabindex])]:scroll-mb-64 [&_:is(input,textarea,button)]:scroll-mt-16"
      {...steady.typing}
    >
      {notices}
      {draft && <Totals draft={draft} stale={state.stale} />}
      {draft?.target && groups.length === 0 && (
        <p className="rounded-lg bg-info-soft px-3 py-2 text-sm break-words">
          Vinculação aberta pela {obligationName(draft.target)}, de {draft.target.counterparty.name}.
        </p>
      )}
      {groups.map((g) => {
        const target = values!.targets.find((t) => t.targetId === g.target.id);
        const rowIssues = g.rowIds.flatMap((id) => planned.get(id)?.issues ?? []);
        return (
          <GroupCard
            key={g.target.id}
            group={g}
            reason={target?.reason ?? null}
            reasonNeeded={[...g.issues, ...rowIssues].some((i) => i.acknowledged && C.boletoIssueNeedsReason(i.code))}
            stale={state.stale}
            onTarget={(patch, now) => void state.patchTarget(g.target.id, patch, now)}
            onRelease={FIXED.includes(g.identification) ? undefined : () => void state.reject(g.rowIds, g.target.id)}
          >
            <ul aria-label="Boletos desta nota" className="space-y-3">
              {g.rowIds.map((id) => row(id, true))}
            </ul>
          </GroupCard>
        );
      })}
      {unassigned.map((u) => (
        <UnassignedCard
          key={u.rowIds.join()}
          cluster={u}
          rows={u.rowIds.flatMap((id) => {
            const number = numbers.get(id);
            return number ? [{ id, number, amount: planned.get(id)?.effectiveAmount ?? null }] : [];
          })}
          data={data}
          unitId={unitId}
          onChoose={(rowIds, id) => void state.assign(rowIds, id)}
          onNewExpense={
            options && !draft?.target
              ? (rowIds) => {
                  // A primeira leitura só vale para os boletos daquele mesmo arquivo.
                  const read = initialFiles?.[0] ? state.idOf(initialFiles[0]) : null;
                  const own = !!read && rowIds.every((id) => rows.some((r) => r.id === id && r.fileId === read));
                  setExpense({ rowIds, seed: own ? seed : undefined });
                  setStep("expense");
                }
              : undefined
          }
        >
          <ul aria-label="Boletos sem nota" className="space-y-3">
            {u.rowIds.map((id) => row(id, false))}
          </ul>
        </UnassignedCard>
      ))}
      {already.length > 0 && (
        <section aria-label="Já vinculados" className="space-y-3 rounded-xl border p-3 sm:p-4">
          <h3 className="font-semibold">Já {already.length === 1 ? "vinculado" : "vinculados"}</h3>
          <p className="text-sm text-muted-foreground">
            {already.length === 1 ? "Este boleto já está" : "Estes boletos já estão"} em Contas a pagar. Não precisa
            vincular de novo.
          </p>
          <ul className="space-y-3">{already.map((r) => row(r.id, true))}</ul>
          <AccountLinks rows={already.flatMap((r) => planned.get(r.id) ?? [])} />
        </section>
      )}
      {others.length > 0 && (
        <section aria-label="Outros boletos" className="space-y-3 rounded-xl border p-3 sm:p-4">
          <ul className="space-y-3">{others.map((r) => row(r.id, false))}</ul>
        </section>
      )}
      <Details
        title="Adicionar outro boleto"
        aside={plainFiles(files.length)}
        open={addOpen}
        // O navegador também avisa quando é a tela que abre ou fecha: só a escolha da pessoa conta.
        onToggle={(now) => now !== addOpen && setAdding(now)}
      >
        {add}
        {files.length > 0 && (
          <ul aria-label="Arquivos desta conferência" className="divide-y border-t text-sm">
            {files.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 break-words">
                  {f.fileName}
                  <span className="block text-xs text-muted-foreground">
                    {f.pages > 0 && `${String(f.pagesRead)} de ${String(f.pages)} páginas com texto reconhecido`}
                    {f.storedIn && ` · já guardado em ${f.storedIn.label}`}
                  </span>
                </span>
                <span className="flex flex-wrap gap-2">
                  {f.pagesRead < Math.max(f.pages, 1) && !rows.some((r) => r.fileId === f.id) && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-9"
                      disabled={!!state.progress}
                      onClick={() => void state.rescan(f)}
                    >
                      Procurar boletos<span className="sr-only"> em {f.fileName}</span>
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-9"
                    onClick={() => {
                      setSelected({ rowId: null, fileId: f.id });
                      setTab("document");
                    }}
                  >
                    Ver<span className="sr-only"> {f.fileName}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-9"
                    disabled={!!state.progress}
                    onClick={() => void state.removeFile(f.id)}
                  >
                    <Trash2Icon aria-hidden="true" />
                    Tirar<span className="sr-only"> {f.fileName} e os boletos que vieram dele</span>
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Details>

      <div className="sticky -bottom-4 -mx-1 -mb-4 space-y-3 border-t bg-background px-1 pt-3 pb-4 [&_button]:scroll-my-0!">
        {missing.length > 0 && !state.stale && (
          <div className="text-sm" id="boletos-falta">
            <p className="font-medium">{readyRows > 0 ? "O que ainda falta:" : "Para vincular, falta:"}</p>
            <ul className="mt-1 space-y-1">
              {missing.slice(0, 3).map((m) => (
                <li key={`${m.rowId ?? ""}${m.text}`} className="flex flex-wrap items-baseline gap-x-2">
                  <span>{m.text}</span>
                  {m.rowId && (
                    <button
                      type="button"
                      className="min-h-6 font-medium text-link underline"
                      onClick={() => focusRow(m.rowId!)}
                    >
                      Ir para o boleto {numbers.get(m.rowId)}
                    </button>
                  )}
                </li>
              ))}
              {missing.length > 3 && <li>E mais {String(missing.length - 3)}.</li>}
            </ul>
          </div>
        )}
        <p role="status" className="text-xs text-muted-foreground">
          {state.progress
            ? "Ainda lendo os arquivos. Nenhuma conta mudou."
            : state.saving || (state.stale && !state.error)
              ? "Guardando e conferindo…"
              : state.stale
                ? "Há mudanças por guardar. Nenhuma conta mudou."
                : "Tudo guardado. Nenhuma conta mudou ainda."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            className="h-auto min-h-10 whitespace-normal"
            loading={busy}
            disabled={blocked || ready.length === 0}
            aria-describedby={ready.length === 0 && missing.length > 0 ? "boletos-falta" : undefined}
            onClick={() => void link(ready.map((g) => g.target.id))}
          >
            {ready.length === 0
              ? "Vincular boletos"
              : `Vincular ${boletos(readyRows)} ${ready.length === 1 ? toObligation(ready[0]!.target) : `às ${String(ready.length)} notas`}`}
          </Button>
          {groups.length > 0 && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                const all = groups.flatMap((g) => g.rowIds);
                setEditing((old) => (all.every((id) => old.includes(id)) ? [] : all));
                if (all[0]) focusRow(all[0]);
              }}
            >
              Revisar parcelas
            </Button>
          )}
          <Button type="button" variant="outline" onClick={() => void later()}>
            Salvar para conferir
          </Button>
          <Button type="button" variant="ghost" onClick={() => setDiscarding(true)}>
            Descartar
          </Button>
        </div>
      </div>
    </div>
  );

  const discard = discarding && (
    <div role="alertdialog" aria-label="Descartar a conferência" className="space-y-3 rounded-lg bg-warning-soft p-4">
      <p className="text-sm">
        Descartar esta conferência apaga os arquivos e o que você preencheu aqui. As contas a pagar não mudam.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button autoFocus type="button" onClick={() => setDiscarding(false)}>
          Continuar conferindo
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            void state.discard().then(
              () => {
                onChange();
                onClose();
              },
              (e: unknown) => {
                setDiscarding(false);
                state.setError(e);
              },
            )
          }
        >
          Descartar
        </Button>
      </div>
    </div>
  );

  const leave = leaving && (
    <div role="alertdialog" aria-label="Fechar a conferência" className="space-y-3 rounded-lg bg-warning-soft p-4">
      <p className="text-sm">
        {leaving === "reading"
          ? "Ainda estamos lendo os arquivos. Se fechar agora, os que faltam ficam de fora desta conferência."
          : "As últimas mudanças ainda não foram guardadas. Se fechar agora, elas podem se perder. Nenhuma conta mudou."}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          autoFocus
          type="button"
          onClick={() => {
            setLeaving(undefined);
            if (leaving === "unsaved") void state.retry();
          }}
        >
          {leaving === "reading" ? "Continuar aqui" : "Tentar guardar de novo"}
        </Button>
        <Button type="button" variant="outline" onClick={onClose}>
          Fechar assim mesmo
        </Button>
      </div>
    </div>
  );

  const left =
    draft?.status === "open" ? draft.rows.filter((r) => r.state === "ready" || r.state === "pending").length : 0;
  const body =
    step === "done" ? (
      <div className="space-y-4">
        <div role="status" tabIndex={-1} ref={focusNow} className="outline-none">
          <ul className="space-y-3">
            {linked.map((o) => (
              <LinkOutcome key={o.operationId} outcome={o} />
            ))}
          </ul>
        </div>
        {left > 0 && (
          <Notice>
            {left === 1 ? "Um boleto continua" : `${String(left)} boletos continuam`} nesta conferência, sem nota
            confirmada.
          </Notice>
        )}
        <div className="flex flex-wrap gap-2">
          {left > 0 && (
            <Button type="button" onClick={() => setStep("work")}>
              Continuar a conferência
            </Button>
          )}
          {linked.map((o) => (
            <Button key={o.operationId} asChild variant="outline" className="h-auto min-h-10 whitespace-normal">
              <Link href={`/financeiro/titulos/${o.target.id}`} onClick={onClose}>
                Ver a conta e {o.target.parcels === 1 ? "a parcela" : `as ${parcels(o.target.parcels)}`}
                {linked.length > 1 && `: ${obligationName(o.target)}`}
                <ArrowRightIcon aria-hidden="true" />
              </Link>
            </Button>
          ))}
          <Button type="button" variant={left > 0 ? "ghost" : "default"} onClick={onClose}>
            Fechar
          </Button>
        </div>
      </div>
    ) : state.loading ? (
      <p role="status">Abrindo a conferência…</p>
    ) : step === "expense" && options && draft ? (
      <div className="space-y-4">
        <Button type="button" variant="ghost" size="sm" onClick={() => setStep("work")}>
          Voltar aos boletos
        </Button>
        <p className="text-sm">
          Só para compra que ainda não está em Contas a pagar. O sistema confere de novo se ela já existe antes de
          lançar.
        </p>
        <TitleForm
          direction="payable"
          options={options}
          defaultUnitId={unitId}
          draft={expenseDraft(
            draft.rows.filter((r) => expense.rowIds.includes(r.id)),
            options,
            expense.seed,
          )}
          onUseExisting={(id) => {
            void state.assign(expense.rowIds, id);
            setStep("work");
          }}
          onDone={(titles) => void linkCreated(titles[0]!.id)}
        />
      </div>
    ) : working ? (
      review
    ) : draftId && !draft ? (
      // A conferência guardada não abriu. Começar outra no lugar dela deixaria a primeira esquecida.
      <div className="space-y-5">
        {notices}
        <Button type="button" variant="outline" onClick={onClose}>
          Fechar
        </Button>
      </div>
    ) : (
      <div className="space-y-5">
        {notices}
        {!state.progress && add}
      </div>
    );

  const wide = step !== "done" && files.length > 0;
  return (
    <Modal
      wide={wide}
      title={
        step === "done"
          ? "Boletos vinculados"
          : step === "expense"
            ? "Cadastrar nova despesa"
            : working
              ? "Conferir boletos"
              : "Vincular boletos"
      }
      description={
        step === "done"
          ? "O total da compra não mudou."
          : "Os boletos entram na nota que já existe. O total da compra não muda, e nada é aprovado nem pago."
      }
      onClose={() => (step === "done" ? onClose() : void later())}
    >
      {leave}
      {discard}
      {wide && shownFile ? (
        <ReviewPanes
          tab={tab}
          onTab={setTab}
          document={
            <DraftDocument
              files={files}
              shown={shownFile}
              page={shownPage}
              fileOf={state.fileOf}
              onSelect={(fileId) => setSelected({ rowId: null, fileId })}
            />
          }
        >
          {body}
        </ReviewPanes>
      ) : (
        body
      )}
    </Modal>
  );
}

/** Onde "Não é esta nota" não cabe: a conta de onde a vinculação foi aberta e a que já tem este código. */
const FIXED: readonly C.BoletoIdentification[] = ["explicit_target", "linked_code"];
const plainFiles = (n: number) => (n === 0 ? undefined : n === 1 ? "1 arquivo" : `${String(n)} arquivos`);

/** A lista curta do que impede ou adia a vinculação, na ordem das linhas. */
function missingOf(draft: C.BoletoDraft, numbers: ReadonlyMap<string, number>): Missing[] {
  const found: Missing[] = [];
  const active = draft.rows.filter((r) => r.state === "pending" || r.state === "ready");
  for (const r of active) {
    const first = r.issues.find((i) => i.level === "block") ?? r.issues.find(open);
    if (first)
      found.push({
        text: `Boleto ${String(numbers.get(r.id) ?? "")}: ${C.BOLETO_ISSUE_LABELS[first.code]}.`,
        rowId: r.id,
      });
  }
  for (const u of draft.unassigned) {
    const list = u.rowIds.map((id) => numbers.get(id)).join(", ");
    found.push({
      text: `Escolher a nota ${u.rowIds.length === 1 ? "do boleto" : "dos boletos"} ${list}.`,
      rowId: null,
    });
  }
  for (const g of draft.groups) {
    if (g.state === "ready") continue;
    const issues = g.issues.filter(open);
    for (const i of issues)
      found.push({
        // O número já está no aviso da nota, com a caixa de confirmar.
        text: `${C.BOLETO_ISSUE_LABELS[i.code]}${i.detail && i.level === "block" ? `. ${i.detail}` : ""}.`,
        rowId: i.rowId,
      });
    if (issues.length === 0 && !draft.rows.some((r) => g.rowIds.includes(r.id) && r.issues.some(open)))
      found.push({ text: "Escrever o motivo da divergência aceita.", rowId: null });
  }
  return found;
}

/** Os três números da leitura, cada um com o seu nome, e a soma das próprias linhas. */
function Totals({ draft, stale }: { draft: C.BoletoDraft; stale: boolean }) {
  const { totals } = draft;
  const count = draft.rows.filter((r) => r.state !== "excluded").length;
  const items: (readonly [string, string])[] = [
    ["Códigos conferidos", `${String(totals.codes)} de ${String(count)}`],
    ...(totals.pages > 0
      ? [["Páginas com texto reconhecido", `${String(totals.pagesRead)} de ${String(totals.pages)}`] as const]
      : []),
    ["Boletos prontos", `${String(totals.ready)} de ${String(count)}`],
  ];
  return (
    <section aria-label="Resumo da leitura" aria-busy={stale} className="space-y-2">
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
        {items.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm">
        Subtotal identificado: <Money value={totals.identified} className="font-semibold" />
        {totals.missingAmount > 0 &&
          ` · ${totals.missingAmount === 1 ? "1 boleto ainda sem valor" : `${String(totals.missingAmount)} boletos ainda sem valor`}`}
        {totals.missingDue > 0 &&
          ` · ${totals.missingDue === 1 ? "1 sem vencimento" : `${String(totals.missingDue)} sem vencimento`}`}
      </p>
      {totals.pages > totals.pagesRead && !draft.imageReading && (
        <p className="text-xs text-muted-foreground">
          As páginas escaneadas são imagens: o sistema procura o código de barras nelas. O que faltar, você preenche com
          o documento ao lado.
        </p>
      )}
    </section>
  );
}

function AccountLinks({ rows }: { rows: readonly C.BoletoDraftRow[] }) {
  const targets = new Map(
    rows.flatMap((r) => (r.linkedTo ? [[r.linkedTo.obligationId, r.linkedTo.label] as const] : [])),
  );
  if (targets.size === 0) return null;
  return (
    <ul className="space-y-1 text-sm">
      {[...targets].map(([id, label]) => (
        <li key={id}>
          <Link
            className="inline-flex min-h-8 items-center text-link underline"
            href={`/financeiro/titulos/${id}`}
            target="_blank"
          >
            Ver a conta: {label}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function DraftDocument({
  files,
  shown,
  page,
  fileOf,
  onSelect,
}: {
  files: readonly C.BoletoDraftFile[];
  shown: C.BoletoDraftFile;
  page: number | null;
  fileOf: (id: string) => Promise<Blob>;
  onSelect: (id: string) => void;
}) {
  const [loaded, setLoaded] = useState<{ id: string; blob: Blob | null }>();
  const id = shown.id;
  const load = useCallback(() => {
    let live = true;
    fileOf(id).then(
      (blob) => live && setLoaded({ id, blob }),
      () => live && setLoaded({ id, blob: null }),
    );
    return () => {
      live = false;
    };
  }, [fileOf, id]);
  useEffect(load, [load]);
  const blob = loaded?.id === id ? loaded.blob : undefined;
  return (
    <div className="space-y-3">
      {files.length > 1 && (
        <div role="group" aria-label="Arquivos" className="flex flex-wrap gap-2">
          {files.map((f) => (
            <Button
              key={f.id}
              type="button"
              size="sm"
              variant={f.id === id ? "secondary" : "outline"}
              className="h-auto min-h-9 max-w-full whitespace-normal break-all"
              aria-pressed={f.id === id}
              onClick={() => onSelect(f.id)}
            >
              {f.fileName}
            </Button>
          ))}
        </div>
      )}
      {blob ? (
        <DocumentPreview file={blob} name={shown.fileName} page={page} />
      ) : blob === null ? (
        <div className="space-y-2 rounded-lg border bg-muted p-4 text-sm">
          <p>Não foi possível abrir o arquivo. Os dados dos boletos continuam guardados.</p>
          <Button type="button" variant="outline" size="sm" onClick={load}>
            Tentar de novo
          </Button>
        </div>
      ) : (
        <p role="status" className="text-sm">
          Abrindo o arquivo…
        </p>
      )}
    </div>
  );
}

const same = <T,>(items: readonly (T | null)[]): T | null =>
  items.length > 0 && items.every((v) => v === items[0]) ? (items[0] ?? null) : null;
/** O lançamento novo já vem com o que os boletos dizem; o resto fica em branco para a pessoa. */
function expenseDraft(
  rows: readonly C.BoletoDraftRow[],
  options: FinanceOptions,
  seed?: C.FinanceTitleDocumentDraft,
): C.FinanceTitleDocumentDraft {
  const draft = { ...(seed ?? emptyFinanceDraft({ source: "local", kind: "boleto", warnings: [] })) };
  const cnpj = same(rows.map((r) => r.beneficiaryCnpj));
  const name = same(rows.map((r) => r.beneficiaryName));
  const filled = new Set<C.FinanceDraftField>(draft.filled);
  if (!draft.supplier && (cnpj || name)) {
    draft.supplier = { supplierId: null, name, cnpj, cpfMasked: null };
    filled.add("supplier");
  }
  const documentNumber = same(rows.map((r) => r.documentRef));
  if (!draft.documentNumber && documentNumber) {
    draft.documentNumber = documentNumber;
    filled.add("documentNumber");
  }
  const first = rows[0];
  if (rows.length === 1 && first) {
    // O que a pessoa conferiu vale mais que a primeira leitura.
    draft.parcels = [];
    draft.amount = first.principal;
    draft.dueOn = first.effectiveDueOn;
    draft.paymentCode = first.digitableLine;
    if (first.principal) filled.add("amount");
    if (first.effectiveDueOn) filled.add("dueOn");
    if (first.digitableLine) filled.add("paymentCode");
  }
  const base = matchSupplier(
    { ...draft, filled: C.FINANCE_DRAFT_FIELDS.filter((f) => filled.has(f)) },
    options.suppliers,
  );
  return rows.length > 1
    ? withParcels(
        base,
        rows.map((r) => ({ dueOn: r.effectiveDueOn, amount: r.principal, paymentCode: r.digitableLine })),
      )
    : base;
}
