"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type * as C from "@sl/contracts";
import { ProblemError } from "@/lib/api/problem";
import type { StockData } from "../data";

export type SaveStatus =
  /** Nota em branco: ainda não há o que guardar. */
  | "blank"
  /** Guardado como está na tela. */
  | "saved"
  | "saving"
  /** Falhou: o que foi preenchido continua na tela. */
  | "error"
  /** Outra tela salvou antes: nada é sobrescrito. */
  | "conflict"
  /** Não está mais guardada: foi lançada ou descartada em outra tela. */
  | "gone"
  /** Outra pessoa já está com esta nota: segue só nesta tela. */
  | "taken";
export interface SaveState {
  status: SaveStatus;
  error?: unknown;
  at?: string;
}
const DELAY = 700;
const STOPPED: readonly SaveStatus[] = ["conflict", "gone", "taken"];

/**
 * Guarda a conferência sozinha, um envio por vez. Sair da tela ou trocar de unidade envia o que faltava; se não der, a
 * pessoa é avisada antes de perder.
 */
export function useAutosave({
  stock,
  id,
  version,
  initial,
  saved: startsSaved,
  form,
  pendingCount,
  create,
  onCreated,
  onLeave,
  blocked,
}: {
  stock: StockData;
  id: string | null;
  version: number | null;
  initial: C.StockReceiptDraftForm;
  /** A conferência chega igual ao que está guardado (ou é uma nota em branco, que ainda não precisa guardar). */
  saved: boolean;
  form: C.StockReceiptDraftForm;
  pendingCount: number;
  create: (form: C.StockReceiptDraftForm, pendingCount: number) => Promise<C.StockReceiptDraft>;
  onCreated: (draft: C.StockReceiptDraft) => void;
  /** A tela fechou com algo por guardar: o último envio, para quem abrir a lista ou a nota esperar por ele. */
  onLeave: (last: Promise<void>) => void;
  blocked?: SaveState;
}) {
  const [state, setState] = useState<SaveState>(
    blocked ?? { status: !startsSaved ? "saving" : id === null ? "blank" : "saved" },
  );
  const [initialJson] = useState(() => JSON.stringify(initial));
  const json = JSON.stringify(form);
  const live = useRef({
    id,
    version,
    saved: startsSaved ? initialJson : "",
    json: initialJson,
    pendingCount,
    closed: false,
    status: state.status,
    running: null as Promise<void> | null,
    /** Guardada pela primeira vez enquanto a entrada era confirmada: a página ainda não sabe do id. */
    created: null as C.StockReceiptDraft | null,
  });
  const actions = useRef({ stock, create, onCreated, onLeave });
  useEffect(() => {
    actions.current = { stock, create, onCreated, onLeave };
    live.current.json = json;
    live.current.pendingCount = pendingCount;
  });
  const put = useCallback((next: SaveState) => {
    live.current.status = next.status;
    setState(next);
  }, []);
  const save = useCallback((): Promise<void> => {
    const c = live.current;
    if (c.closed || STOPPED.includes(c.status)) return Promise.resolve();
    if (c.running) return c.running;
    const run = (async () => {
      while (!c.closed && c.json !== c.saved) {
        const sent = c.json;
        const body = JSON.parse(sent) as C.StockReceiptDraftForm;
        put({ status: "saving" });
        try {
          const first = c.id === null;
          const result = first
            ? await actions.current.create(body, c.pendingCount)
            : await actions.current.stock.updateReceiptDraft(c.id!, {
                version: c.version!,
                form: body,
                pendingCount: c.pendingCount,
              });
          c.id = result.id;
          c.version = result.version;
          c.saved = sent;
          if (c.closed) {
            if (first) c.created = result;
            return;
          }
          if (first) actions.current.onCreated(result);
          if (c.json === c.saved) put({ status: "saved", at: result.updated.at });
        } catch (error) {
          if (c.closed) return;
          const code = error instanceof ProblemError ? error.code : null;
          put({
            status:
              code === "resource.version_conflict"
                ? "conflict"
                : code === "resource.not_found"
                  ? "gone"
                  : code === "stock.receipt_draft_exists"
                    ? "taken"
                    : "error",
            error,
          });
          return;
        }
      }
    })().finally(() => {
      c.running = null;
    });
    c.running = run;
    return run;
  }, [put]);
  useEffect(() => {
    if (json === live.current.saved) return;
    const timer = window.setTimeout(() => void save(), DELAY);
    return () => window.clearTimeout(timer);
  }, [json, save]);
  useEffect(() => {
    const c = live.current;
    const waiting = () => !c.closed && c.json !== c.saved;
    const unload = (e: BeforeUnloadEvent) => {
      if (!waiting()) return;
      void save();
      e.preventDefault();
      e.returnValue = true;
    };
    const unit = (e: Event) => {
      if (!waiting()) return;
      if (c.status === "error" || STOPPED.includes(c.status)) {
        if (!window.confirm("Parte da conferência não foi guardada. Trocar de unidade e perder essa parte?"))
          e.preventDefault();
      } else void save();
    };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("unit-will-change", unit);
    return () => {
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("unit-will-change", unit);
      if (waiting()) actions.current.onLeave(save());
    };
  }, [save]);
  /** Para de guardar e espera o envio em andamento: a entrada ou o descarte vem a seguir. Devolve o id guardado. */
  const settle = useCallback(async () => {
    const c = live.current;
    c.closed = true;
    await c.running;
    return c.id;
  }, []);
  /** A entrada ou o descarte não aconteceu: volta a guardar. */
  const resume = useCallback(() => {
    const c = live.current;
    c.closed = false;
    if (c.created) {
      actions.current.onCreated(c.created);
      c.created = null;
    }
    void save();
  }, [save]);
  return { state, save, settle, resume };
}
