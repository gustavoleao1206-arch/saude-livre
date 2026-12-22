"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FieldValues } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Modal, Notice, SupplyError, useCommerce } from "@/features/sales/shared";
import { useSession } from "@/lib/session/session-provider";
import { DocumentWarnings, useDocumentReadingStatus } from "../document-reader";
import {
  createDocumentReadingData,
  documentFileProblem,
  matchSupplier,
  type DocumentReadingStage,
  type StoredDocument,
} from "../document-reading-data";
import { TitleForm, type FinanceOptions } from "../title-form";
import { DocumentIntake, ReadingFailure, readingErrorMessage, readingFailure, ReadingStages } from "./intake";
import { DocumentMatches, LinkForm, matchRequest } from "./matches";
import { DocumentPreview } from "./preview";
import { ReviewPanes } from "./review-panes";

type Step =
  | { readonly name: "pick" }
  | { readonly name: "reading"; readonly stage: DocumentReadingStage }
  | { readonly name: "failed"; readonly reason: string; readonly retry: boolean }
  /** A conta deste documento já existe, ou pode existir. */
  | { readonly name: "matches" }
  /** `kept`: o que a pessoa já tinha corrigido antes de ler de novo. */
  | { readonly name: "form"; readonly kept: FieldValues }
  /** A despesa fixa já gerou a conta do mês: atualiza a que existe. */
  | { readonly name: "edit"; readonly title: C.FinanceTitle }
  /** A conta foi gravada, e só o arquivo não foi guardado: tentar de novo nunca lança outra conta. */
  | { readonly name: "store"; readonly titleId: string; readonly done: string };

const monthLabel = (iso: string) =>
  new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${iso}T12:00:00Z`),
  );

/**
 * Ler o documento, conferir ao lado dele e salvar (ADR-0064). Serve os pagamentos, a despesa fixa e o detalhe da conta
 * (`target`). Nada é gravado antes da confirmação da pessoa.
 */
export function DocumentTitleFlow({
  label = "Ler documento",
  ...props
}: Omit<DocumentTitleDialogProps, "onClose"> & { label?: string }) {
  const [open, setOpen] = useState(false);
  const status = useDocumentReadingStatus();
  return (
    <>
      <Button type="button" variant="outline" disabled={!props.options} onClick={() => setOpen(true)}>
        {label}
      </Button>
      {open && <DocumentTitleDialog {...props} status={status} onClose={() => setOpen(false)} />}
    </>
  );
}

export interface DocumentTitleDialogProps {
  options?: FinanceOptions;
  onDone: (message: string) => void;
  onClose: () => void;
  unitId?: string;
  status?: C.DocumentReadingStatus;
  /** O arquivo já escolhido (solto na página): a leitura começa ao abrir. */
  initialFile?: File;
  /** Anexar a esta conta, em vez de procurar uma. */
  target?: C.FinanceTitle;
}

export function DocumentTitleDialog({
  options,
  onDone,
  onClose,
  unitId,
  status,
  initialFile,
  target,
}: DocumentTitleDialogProps) {
  const session = useSession();
  const { finance, canAt } = useCommerce();
  const data = useMemo(
    () => createDocumentReadingData(unitId ? { ...session, activeUnitId: unitId } : session),
    [session, unitId],
  );
  const [step, setStep] = useState<Step>({ name: "pick" });
  const [file, setFile] = useState<File>();
  const [draft, setDraft] = useState<C.FinanceTitleDocumentDraft>();
  const [matches, setMatches] = useState<readonly C.FinanceDocumentMatch[]>([]);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const stored = useRef<Promise<StoredDocument>>(undefined);
  const kept = useRef<FieldValues>({});
  const last = useRef<File>(undefined);
  const useful = useRef(false);
  const run = useRef<AbortController>(undefined);
  const [reads, setReads] = useState(0);
  useEffect(() => () => run.current?.abort(), []);

  const suppliers = options?.suppliers;
  const ocr = status?.ocrEnabled;
  const lookupUnit = unitId ?? session.activeUnitId!;
  const read = useCallback(
    async (chosen: File) => {
      if (!suppliers) return;
      run.current?.abort();
      const current = new AbortController();
      run.current = current;
      const live = () => run.current === current && !current.signal.aborted;
      setError(undefined);
      setMatches([]);
      const problem = documentFileProblem(chosen);
      if (problem) {
        setStep({ name: "failed", reason: problem, retry: false });
        return;
      }
      // Outro documento no lugar de um que foi lido: as correções eram do anterior. Na nova tentativa, elas ficam.
      if (last.current && last.current !== chosen && useful.current) kept.current = {};
      last.current = chosen;
      useful.current = false;
      setFile(chosen);
      setStep({ name: "reading", stage: "sending" });
      stored.current = data.toStore(chosen);
      // Quem usa o arquivo guardado trata a falha; aqui só não pode virar um erro solto.
      stored.current.catch(() => {});
      try {
        const next = matchSupplier(
          await data.read(chosen, {
            signal: current.signal,
            ocr,
            onStage: (stage) => {
              if (live()) setStep({ name: "reading", stage });
            },
          }),
          suppliers,
        );
        if (!live()) return;
        setDraft(next);
        const failure = readingFailure(next);
        if (failure) {
          setStep({ name: "failed", reason: failure, retry: true });
          return;
        }
        useful.current = true;
        // A busca é uma ajuda: sem resposta, a pessoa segue para o lançamento.
        const sha256 = await stored.current.then((s) => s.sha256).catch(() => null);
        const found = await data
          .matches(matchRequest(next, lookupUnit, sha256))
          .catch(() => [] as C.FinanceDocumentMatch[]);
        if (!live()) return;
        const recurring = next.recurringMatch?.title?.id;
        const rows = found.filter(
          (m) => (m.title.id !== recurring || m.level === "duplicate") && m.title.id !== target?.id,
        );
        setMatches(rows);
        setReads((n) => n + 1);
        setStep(
          target || rows.length > 0 || recurring ? { name: "matches" } : { name: "form", kept: { ...kept.current } },
        );
      } catch (e) {
        if (live()) setStep({ name: "failed", reason: readingErrorMessage(e), retry: true });
      }
    },
    [data, suppliers, ocr, lookupUnit, target],
  );

  const started = useRef(false);
  useEffect(() => {
    if (!initialFile || started.current) return;
    started.current = true;
    // O arquivo solto na página já é a escolha da pessoa: a leitura começa com a janela.
    void read(initialFile);
  }, [initialFile, read]);

  const store = useCallback(
    async (titleId: string, done: string) => {
      if (!file) {
        onDone(done);
        onClose();
        return;
      }
      setBusy(true);
      setError(undefined);
      try {
        await data.attach(titleId, (await (stored.current ?? data.toStore(file))).file);
        onDone(`${done} O arquivo ficou guardado na conta.`);
        onClose();
      } catch (e) {
        setError(e);
        stored.current = undefined;
        setStep({ name: "store", titleId, done });
      } finally {
        setBusy(false);
      }
    },
    [data, file, onClose, onDone],
  );
  const link = async (titles: C.FinanceTitleLinkDocumentRequest["titles"]) => {
    const linked = await data.link({ documentNumber: draft?.documentNumber ?? null, titles });
    const parts = titles[0]!.parcels.length;
    await store(
      linked[0]!.id,
      titles.length > 1
        ? "Documento vinculado às parcelas que já existiam."
        : parts > 1
          ? `Conta dividida em ${String(parts)} parcelas, sem lançar outra.`
          : "Documento vinculado à conta que já existia.",
    );
  };
  const manual = () => {
    setMatches([]);
    setStep({ name: "form", kept: { ...kept.current } });
  };
  const restart = () => {
    run.current?.abort();
    setStep({ name: "pick" });
  };
  const close = () => {
    const edited = (step.name === "form" || step.name === "edit") && Object.keys(kept.current).length > 0;
    if (edited && !leaving) setLeaving(true);
    else onClose();
  };
  const before = step.name === "form" ? step.kept : undefined;
  const onValues = useCallback(
    (changed: FieldValues) => {
      kept.current = { ...before, ...changed };
    },
    [before],
  );

  const wide = !!file && ["matches", "form", "edit", "failed"].includes(step.name);
  const recurring = draft?.recurringMatch;
  const body =
    step.name === "pick" ? (
      <DocumentIntake status={status} onFile={(chosen) => void read(chosen)} />
    ) : step.name === "reading" ? (
      <ReadingStages stage={step.stage} fileName={file?.name ?? ""} onCancel={restart} />
    ) : step.name === "failed" ? (
      <ReadingFailure
        reason={step.reason}
        onRetry={step.retry && file ? () => void read(file) : undefined}
        onChange={restart}
        onManual={manual}
      />
    ) : step.name === "store" ? (
      <div className="space-y-4">
        <Notice>{step.done} Só o arquivo não foi guardado.</Notice>
        <SupplyError error={error} />
        <div className="flex flex-wrap gap-2">
          <Button loading={busy} onClick={() => void store(step.titleId, step.done)}>
            Guardar o arquivo de novo
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              onDone(step.done);
              onClose();
            }}
          >
            Fechar sem o arquivo
          </Button>
        </div>
      </div>
    ) : options ? (
      <>
        {step.name !== "edit" && file && draft && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => void read(file)}>
              Ler de novo
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={restart}>
              Trocar arquivo
            </Button>
          </div>
        )}
        {step.name === "matches" && draft ? (
          <>
            <DocumentWarnings draft={draft} />
            {target && <TargetTitle title={target} draft={draft} onLink={link} onStore={store} />}
            {recurring?.title && (
              <section className="space-y-3 rounded-xl border p-4">
                <p>Esta conta é da despesa fixa &quot;{recurring.description}&quot;.</p>
                <SupplyError error={error} />
                <Button
                  className="h-auto min-h-10 whitespace-normal text-left"
                  loading={busy}
                  onClick={async () => {
                    setBusy(true);
                    setError(undefined);
                    try {
                      const current = await finance.title(recurring.title!.id);
                      if (!canAt(current.unitId, "finance.write")) throw new Error("permission");
                      setStep({ name: "edit", title: current });
                    } catch (e) {
                      setError(e);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Atualizar a conta de {monthLabel(recurring.title.dueOn)}
                </Button>
              </section>
            )}
            {matches.length > 0 ? (
              <DocumentMatches
                key={reads}
                matches={matches}
                draft={draft}
                onLink={link}
                onAttachOnly={(id) => store(id, "Nada mudou na conta.")}
                onNew={manual}
              />
            ) : (
              !target && (
                <Button variant="outline" onClick={manual}>
                  Lançar como conta avulsa
                </Button>
              )
            )}
          </>
        ) : (
          (step.name === "form" || step.name === "edit") && (
            <>
              {recurring && step.name === "form" && !recurring.title && (
                <p>
                  Esta conta é da despesa fixa &quot;{recurring.description}&quot;. A conta deste mês ainda não foi
                  gerada.
                </p>
              )}
              <TitleForm
                key={`${step.name}-${String(reads)}`}
                direction="payable"
                options={options}
                title={step.name === "edit" ? step.title : undefined}
                draft={draft}
                defaultUnitId={unitId}
                kept={step.name === "form" ? step.kept : undefined}
                onValues={onValues}
                onDone={(titles) =>
                  void store(
                    titles[0]!.id,
                    step.name === "edit"
                      ? "Conta do mês atualizada."
                      : titles.length > 1
                        ? `${String(titles.length)} parcelas lançadas. Aguardam aprovação de outra pessoa.`
                        : "Conta lançada. Aguarda aprovação de outra pessoa.",
                  )
                }
                onConflict={onClose}
              />
            </>
          )
        )}
      </>
    ) : null;

  return (
    <Modal
      wide={wide}
      title={
        target
          ? "Anexar documento"
          : step.name === "edit"
            ? "Atualizar conta do mês"
            : step.name === "matches"
              ? "Conferir documento"
              : step.name === "form" || step.name === "store"
                ? "Conferir lançamento"
                : "Ler documento"
      }
      description={
        step.name === "pick" || step.name === "reading"
          ? "O sistema lê e preenche; você confere. Nada é salvo antes da sua confirmação."
          : undefined
      }
      onClose={close}
    >
      {leaving && (
        <div role="alertdialog" aria-label="Sair sem salvar" className="space-y-3 rounded-lg bg-warning-soft p-4">
          <p>Você mudou campos desta conta. Sair sem salvar?</p>
          <div className="flex flex-wrap gap-2">
            <Button autoFocus onClick={() => setLeaving(false)}>
              Continuar conferindo
            </Button>
            <Button variant="outline" onClick={onClose}>
              Sair sem salvar
            </Button>
          </div>
        </div>
      )}
      {wide && file ? (
        <ReviewPanes document={<DocumentPreview file={file} name={file.name} />}>{body}</ReviewPanes>
      ) : (
        body
      )}
    </Modal>
  );
}

/** Aberto a partir da conta: vincula o documento a ela ou só guarda o arquivo. */
function TargetTitle({
  title,
  draft,
  onLink,
  onStore,
}: {
  title: C.FinanceTitle;
  draft: C.FinanceTitleDocumentDraft;
  onLink: (titles: C.FinanceTitleLinkDocumentRequest["titles"]) => Promise<void>;
  onStore: (titleId: string, done: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const open = ["to_review", "open", "approved"].includes(title.status) && title.settledAmount === "0.00";
  const sum = draft.parcels.reduce((s, p) => s + (p.amount ? C.moneyToCents(p.amount) : 0n), 0n);
  const splittable =
    title.status === "to_review" &&
    title.installments === 1 &&
    draft.parcels.length > 1 &&
    sum <= C.moneyToCents(title.amount);
  return (
    <section aria-label="Conta que recebe o documento" className="space-y-3 rounded-xl border p-4">
      <p className="font-semibold">{title.description}</p>
      <p className="text-sm text-muted-foreground">
        {title.counterparty.name} · {title.unitName}
      </p>
      {open && (draft.dueOn || draft.paymentCode || splittable) && (
        <LinkForm
          title={title}
          draft={draft}
          split={splittable}
          parcel={null}
          replacesPaymentCode={
            title.paymentCode !== null && draft.paymentCode !== null && title.paymentCode !== draft.paymentCode
          }
          onLink={onLink}
        />
      )}
      <Button
        type="button"
        variant="outline"
        loading={busy}
        onClick={async () => {
          setBusy(true);
          await onStore(title.id, "Nada mudou na conta.");
          setBusy(false);
        }}
      >
        Só guardar o arquivo
      </Button>
    </section>
  );
}
