"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type * as C from "@sl/contracts";
import { idempotencyKey } from "@/lib/api/idempotency";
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
  /** A nota já está em conferência em outro lugar: segue só nesta tela. */
  | "taken"
  /** A nota já deu entrada. */
  | "received";
export interface SaveState {
  status: SaveStatus;
  error?: unknown;
  at?: string;
  /** O que está guardado: com a tela diferente disto, ainda falta guardar. */
  json?: string;
}
/** O que ficou por guardar ao sair da tela, com o necessário para retomar sem repetir nem sobrescrever. */
export interface Unsent {
  id: string | null;
  version: number | null;
  opening: { key: string; json: string; pendingCount: number } | null;
  unsure: string[];
}
const DELAY = 700;
/** A resposta diz com certeza que nada foi guardado; sem ela, o envio pode ter chegado. */
const refused = (error: unknown) =>
  error instanceof ProblemError && error.status < 500 && error.code !== "conflict.idempotency";
const FAILED: Partial<Record<string, SaveStatus>> = {
  "resource.version_conflict": "conflict",
  "resource.not_found": "gone",
  "stock.receipt_draft_exists": "taken",
  "stock.receipt_duplicate": "received",
};
/** A ordem dos campos muda ao guardar: a comparação não depende dela. */
const ordered = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(ordered)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, v]) => [k, ordered(v)]),
        )
      : value;
const STOPPED: readonly SaveStatus[] = ["conflict", "gone", "taken", "received"];
const accessKeyOf = (json: string) => (JSON.parse(json) as C.StockReceiptDraftForm).invoice.accessKey;
const sameForm = (stored: C.StockReceiptDraftForm, json: string) =>
  JSON.stringify(ordered(stored)) === JSON.stringify(ordered(JSON.parse(json)));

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
  unsent,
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
  /** `key` se repete até ter resposta: um envio que chegou sem resposta não guarda a nota duas vezes. */
  create: (form: C.StockReceiptDraftForm, pendingCount: number, key: string) => Promise<C.StockReceiptDraft>;
  onCreated: (draft: C.StockReceiptDraft) => void;
  /**
   * A tela fechou com algo por guardar: o último envio, para quem abrir a lista ou a nota esperar por ele. Devolve o que
   * não foi guardado, ou nulo quando deu certo.
   */
  onLeave: (last: Promise<Unsent | null>) => void;
  /** A conferência volta de uma saída que não conseguiu guardar. */
  unsent?: Unsent;
  blocked?: SaveState;
}) {
  const [initialJson] = useState(() => JSON.stringify(initial));
  const [state, setState] = useState<SaveState>(
    blocked ?? { status: !startsSaved ? "saving" : id === null ? "blank" : "saved", json: initialJson },
  );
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
    /** O primeiro envio, igual até ter resposta. */
    opening: unsent?.opening ?? (null as Unsent["opening"]),
    /** Envios desta versão que ficaram sem resposta: um deles pode ter sido guardado. */
    unsure: unsent?.unsure ?? ([] as string[]),
    /** A chave da nota que a API recusou: com outra chave, volta a guardar. */
    refusedKey: null as string | null,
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
    const stopped =
      c.status === "conflict" ||
      c.status === "gone" ||
      ((c.status === "taken" || c.status === "received") && accessKeyOf(c.json) === c.refusedKey);
    if (c.closed || stopped) return Promise.resolve();
    if (c.running) return c.running;
    const run = (async () => {
      while (!c.closed && c.json !== c.saved) {
        const first = c.id === null;
        if (first) c.opening ??= { key: idempotencyKey(), json: c.json, pendingCount: c.pendingCount };
        const sent = first ? c.opening!.json : c.json;
        const body = JSON.parse(sent) as C.StockReceiptDraftForm;
        put({ status: "saving" });
        try {
          const result = first
            ? await actions.current.create(body, c.opening!.pendingCount, c.opening!.key)
            : await actions.current.stock.updateReceiptDraft(c.id!, {
                version: c.version!,
                form: body,
                pendingCount: c.pendingCount,
              });
          c.id = result.id;
          c.version = result.version;
          c.saved = sent;
          c.opening = null;
          c.unsure = [];
          if (c.closed) {
            if (first) c.created = result;
            return;
          }
          if (first) actions.current.onCreated(result);
          if (c.json === c.saved) put({ status: "saved", at: result.updated.at, json: c.saved });
        } catch (error) {
          if (!refused(error)) {
            if (!first) c.unsure = [...c.unsure, sent].slice(-20);
          } else if (first) c.opening = null;
          if (c.closed) return;
          const code = error instanceof ProblemError ? error.code : "";
          // A versão andou por causa de um envio nosso que ficou sem resposta: não é outra tela.
          if (code === "resource.version_conflict" && c.unsure.length) {
            const stored = await actions.current.stock.receiptDraft(c.id!).catch(() => null);
            const ours = stored && c.unsure.find((json) => sameForm(stored.form, json));
            if (ours) {
              c.version = stored.version;
              c.saved = ours;
              c.unsure = [];
              if (c.json === c.saved) put({ status: "saved", at: stored.updated.at, json: c.saved });
              continue;
            }
            // Sem conseguir conferir, tenta de novo depois, em vez de culpar outra tela.
            if (!stored) {
              if (!c.closed) put({ status: "error", error });
              return;
            }
          }
          c.refusedKey = accessKeyOf(sent);
          put({ status: FAILED[code] ?? "error", error });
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
        if (
          !window.confirm("Parte da conferência não foi guardada e fica só nesta aba. Trocar de unidade assim mesmo?")
        )
          e.preventDefault();
      } else void save();
    };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("unit-will-change", unit);
    return () => {
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("unit-will-change", unit);
      if (!waiting() || c.status === "gone") return;
      actions.current.onLeave(
        save().then(() => (waiting() ? { id: c.id, version: c.version, opening: c.opening, unsure: c.unsure } : null)),
      );
    };
  }, [save]);
  /** Para de guardar e espera o envio em andamento: a entrada ou o descarte vem a seguir. Devolve o que está guardado. */
  const settle = useCallback(async () => {
    const c = live.current;
    c.closed = true;
    await c.running;
    return c.id === null ? null : { id: c.id, version: c.version! };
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
  // Nos instantes antes do envio, a tela não diz "Guardada" sobre o que ainda não foi.
  const behind = (state.status === "saved" || state.status === "blank") && state.json !== json;
  return { state: behind ? { status: "saving" as const } : state, save, settle, resume };
}
