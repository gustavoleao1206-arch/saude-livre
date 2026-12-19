"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFormContext, type FieldValues } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { problemMessage } from "@/lib/api/problem";
import { NfeXmlError, readNfeFile } from "@/lib/nfe/read-nfe-xml";
import { Modal, formatMoney } from "../shared";
import { ReceiptDocument } from "../receipt-document";
import type { StockData } from "../data";
type Entry = {
  id: number;
  name: string;
  draft?: C.NfeDraft;
  status: "Na fila" | "Em conferência" | "Lançada" | "Não lida" | "Repetida na fila" | "Já lançada" | "Descartada";
  message?: string;
  receiptId?: string;
  saved?: FieldValues;
  /** Por que o XML não foi guardado na API: avisa, sem impedir o recebimento. */
  notStored?: string;
};
export type ReceiptQueueOutcome = { key: string; id?: string; duplicate?: boolean; warning?: string; attempt: number };
export function ReceiptQueue({
  stock,
  onRead,
  onStart,
  onQueued,
  outcome,
}: {
  stock: StockData;
  onRead: (
    draft: C.NfeDraft,
    suggestions: C.StockReceiptDocumentDraft["productSuggestions"],
    messages: string[],
    success: string,
    xml?: { restoring: boolean },
  ) => void;
  onStart: () => void;
  onQueued: (value: boolean) => void;
  outcome?: ReceiptQueueOutcome;
}) {
  const { formState, getValues, reset } = useFormContext();
  const router = useRouter();
  const dirty = formState.isDirty;
  const initial = useRef(structuredClone(getValues()));
  const entries = useRef<Entry[]>([]),
    sequence = useRef(0);
  const [rows, setRows] = useState<Entry[]>([]);
  const [confirmation, setConfirmation] = useState<{ id?: number; discard?: boolean; href?: string }>();
  const active = useRef<number | undefined>(undefined);
  const leaving = useRef(false);
  const handled = useRef<number | undefined>(undefined);
  function publish() {
    setRows([...entries.current]);
  }
  const saveActive = useCallback(() => {
    const current = entries.current.find((row) => row.id === active.current && row.status === "Em conferência");
    if (current) current.saved = structuredClone({ ...getValues(), confirmation: false });
  }, [getValues]);
  const activate = useCallback(
    (entry?: Entry) => {
      saveActive();
      entries.current = entries.current.map((row) => ({
        ...row,
        status: row.id === entry?.id ? "Em conferência" : row.status === "Em conferência" ? "Na fila" : row.status,
      }));
      active.current = entry?.id;
      if (entry?.draft) {
        onQueued(true);
        reset(entry.saved ?? initial.current);
        onRead(
          entry.draft,
          [],
          entry.notStored ? [...entry.draft.warnings, entry.notStored] : entry.draft.warnings,
          entry.saved
            ? "Conferência retomada. Revise os dados e confirme novamente."
            : "Dados importados. Confira apresentações, unidades comerciais e doses dos lotes.",
          { restoring: !!entry.saved },
        );
      } else {
        onQueued(false);
        reset(initial.current);
        onStart();
      }
      setRows([...entries.current]);
    },
    [onRead, onQueued, reset, onStart, saveActive],
  );
  const callbacks = useRef({ activate });
  useEffect(() => {
    callbacks.current = { activate };
  });
  useEffect(() => {
    if (!outcome || handled.current === outcome.attempt) return;
    handled.current = outcome.attempt;
    const entry = entries.current.find((r) => r.id === active.current);
    if (!entry) return;
    entries.current = entries.current.map((row) =>
      row.id === entry.id
        ? {
            ...row,
            status: outcome.duplicate ? "Já lançada" : "Lançada",
            receiptId: outcome.id,
            saved: undefined,
            message: outcome.warning,
          }
        : row,
    );
    // Uma nota só (a fila sem outro arquivo): como antes da fila, abre os detalhes do recebimento lançado.
    if (entries.current.length === 1 && !outcome.duplicate && outcome.id && !outcome.warning) {
      leaving.current = true;
      router.push(`/estoque/recebimentos/${outcome.id}`);
      return;
    }
    callbacks.current.activate(entries.current.find((r) => r.status === "Na fila"));
  }, [outcome, router]);
  const pending = rows.filter((r) => r.status === "Na fila" || r.status === "Em conferência").length;
  useEffect(() => {
    if (!pending) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (leaving.current) return;
      event.preventDefault();
      event.returnValue = `${pending} notas ainda não lançadas`;
    };
    const navigate = (event: MouseEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
      if (!link || link.target === "_blank" || link.getAttribute("href")?.startsWith("#")) return;
      event.preventDefault();
      event.stopPropagation();
      setConfirmation({ href: link.href });
    };
    const originalUrl = window.location.href;
    const back = () => {
      if (leaving.current) return;
      const destination = window.location.href;
      window.history.pushState(null, "", originalUrl);
      setConfirmation({ href: destination });
    };
    window.addEventListener("popstate", back);
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", navigate, true);
    return () => {
      window.removeEventListener("popstate", back);
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", navigate, true);
    };
  }, [pending]);
  function change(id: number, discard = false) {
    const entry = entries.current.find((r) => r.id === id);
    if (!entry) return;
    if (discard) {
      entries.current = entries.current.map((row) =>
        row.id === id ? { ...row, status: "Descartada", saved: undefined } : row,
      );
      if (active.current === id) activate(entries.current.find((r) => r.status === "Na fila"));
      else publish();
    } else activate(entry);
  }
  return (
    <>
      <ReceiptDocument
        stock={stock}
        onStart={onStart}
        onRead={(...args) => {
          saveActive();
          entries.current = entries.current.map((row) =>
            row.status === "Em conferência" ? { ...row, status: "Na fila" } : row,
          );
          active.current = undefined;
          publish();
          onQueued(false);
          onRead(...args);
        }}
        onXmlFiles={async (files, isCurrent) => {
          const batch: Entry[] = [];
          for (const file of files) {
            const row: Entry = { id: ++sequence.current, name: file.name, status: "Na fila" };
            try {
              row.draft = await readNfeFile(file);
              if (
                [...entries.current, ...batch].some(
                  (r) =>
                    r.status !== "Descartada" &&
                    r.status !== "Repetida na fila" &&
                    r.draft?.accessKey === row.draft!.accessKey &&
                    C.isValidNfeAccessKey(row.draft!.accessKey),
                )
              )
                row.status = "Repetida na fila";
            } catch (e) {
              row.status = "Não lida";
              row.message = e instanceof NfeXmlError ? e.message : "Não foi possível ler o XML";
            }
            batch.push(row);
          }
          // Guarda os arquivos antes da conferência: com o XML na API, a entrada é conferida contra a nota (ADR-0054).
          await Promise.all(
            batch.map(async (row, index) => {
              if (row.status !== "Na fila") return;
              try {
                await stock.storeNfe(files[index]!);
              } catch (cause) {
                row.notStored = `O XML não foi guardado: ${problemMessage(cause)}`;
              }
            }),
          );
          if (!isCurrent()) return;
          entries.current.push(...batch);
          if (active.current === undefined && batch.some((r) => r.status === "Na fila"))
            activate(entries.current.find((r) => r.status === "Na fila"));
          else publish();
        }}
      />
      {!!rows.length && (
        <section aria-label="Fila de XML" className="space-y-3 rounded-lg border p-4">
          <h2 className="font-semibold">Fila de XML</h2>
          <p role="status">{pending} notas ainda não lançadas</p>
          {rows.map((r) => (
            <article key={r.id} className="min-w-0 space-y-2 border-t pt-3 [overflow-wrap:anywhere]">
              <p className="font-medium">{r.name}</p>
              {r.draft && (
                <p>
                  Nota {r.draft.number} · {r.draft.issuerName || r.draft.issuerCnpj} ·{" "}
                  {C.MONEY_PATTERN.test(r.draft.total) ? formatMoney(r.draft.total) : "Total pendente"}
                </p>
              )}
              <p>
                {r.status}
                {r.message ? `: ${r.message}` : ""}
              </p>
              {r.receiptId && (
                <Link className="underline" href={`/estoque/recebimentos/${r.receiptId}`}>
                  Ver recebimento
                </Link>
              )}
              {["Na fila", "Em conferência", "Não lida", "Repetida na fila"].includes(r.status) && (
                <div className="flex flex-wrap gap-2">
                  {r.status === "Na fila" && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => (dirty ? setConfirmation({ id: r.id }) : change(r.id))}
                    >
                      {r.saved ? "Retomar nota" : "Conferir nota"} {r.draft?.number}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() =>
                      active.current === r.id && dirty
                        ? setConfirmation({ id: r.id, discard: true })
                        : change(r.id, true)
                    }
                  >
                    Tirar da fila
                  </Button>
                </div>
              )}
            </article>
          ))}
        </section>
      )}
      {confirmation && (
        <Modal
          title={confirmation.href ? "Sair do recebimento" : "Trocar nota da conferência"}
          onClose={() => setConfirmation(undefined)}
        >
          <p>
            {confirmation.href
              ? `${pending} notas ainda não lançadas. A fila será perdida ao sair.`
              : !confirmation.discard && rows.some((r) => r.status === "Em conferência")
                ? "Suas alterações ficarão na fila até sair desta tela. Deseja trocar de nota?"
                : "O formulário tem mudanças. Deseja descartá-las e continuar?"}
          </p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => setConfirmation(undefined)}>
              Voltar à conferência
            </Button>
            <Button
              type="button"
              onClick={() => {
                if (confirmation.href) {
                  leaving.current = true;
                  window.location.assign(confirmation.href);
                  return;
                }
                if (confirmation.id !== undefined) change(confirmation.id, confirmation.discard);
                setConfirmation(undefined);
              }}
            >
              Confirmar
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
