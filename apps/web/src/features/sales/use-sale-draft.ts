"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Sale, SaleCreateRequest, SaleCurrentPrice } from "@sl/contracts";
import { idempotencyKey } from "@/lib/api/idempotency";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { usePatientRedesign } from "@/features/patients/redesign/rollout";
import { useCommerce } from "./shared";
import { createDraft } from "./quick-sale-data";
import type { Cart, Quote } from "./quick-sale-model";
import { readUsed, USED, withUsed } from "./pdv/doses";

export function useDraftGuard(
  pending: boolean,
  locked: boolean,
  question = "Há alterações não salvas. Sair e perder essas alterações?",
) {
  // (ADR-0065) O Voltar do navegador só pergunta com as telas novas ligadas: desligadas, nada muda no balcão e no PDV.
  const guardBack = usePatientRedesign();
  useEffect(() => {
    if (!pending && !locked) return;
    const guard = (e: Event) => {
      if (locked || !window.confirm(question)) {
        e.preventDefault();
        return false;
      }
      return true;
    };
    const unload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    const navigation = (e: MouseEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !(e.target instanceof Element))
        return;
      const link = e.target.closest("a");
      // Baixar um arquivo não sai da tela.
      if (link?.href && !link.target && !link.download && link.href !== window.location.href && !guard(e))
        e.stopPropagation();
    };
    // Precisa da API de navegação. Sem ela, vale só o aviso ao fechar a página.
    const traverse = (e: NavigateEvent) => {
      if (e.navigationType === "traverse" && e.cancelable && e.destination.sameDocument) guard(e);
    };
    const browser = guardBack && "navigation" in window ? window.navigation : undefined;
    browser?.addEventListener("navigate", traverse);
    window.addEventListener("unit-will-change", guard);
    window.addEventListener("sales-view-will-change", guard);
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", navigation, true);
    return () => {
      browser?.removeEventListener("navigate", traverse);
      window.removeEventListener("unit-will-change", guard);
      window.removeEventListener("sales-view-will-change", guard);
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", navigation, true);
    };
  }, [pending, locked, question, guardBack]);
}

type Attempt = { input: SaleCreateRequest; key: string; snapshot: string };
type Failure = { error: unknown; snapshot: string; uncertain?: Attempt };
export const isConflict = (error: unknown) =>
  error instanceof ProblemError &&
  (error.code === "resource.version_conflict" || error.code === "conflict.idempotency");

export function useSaleDraft(
  initial: Sale | undefined,
  cart: Cart,
  quote: Quote,
  prices: SaleCurrentPrice[],
  paused: boolean,
) {
  const { session, sales } = useCommerce();
  const snapshot = JSON.stringify(cart);
  const [saved, setSaved] = useState({ sale: initial, snapshot });
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const writing = useRef(false);
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const changed = saved.snapshot !== snapshot;
  const conflict = isConflict(failure?.error);
  const failed = failure?.snapshot === snapshot || !!failure?.uncertain || conflict;
  const sale = saved.sale;
  // Uma aba pode ter atualizado ou confirmado este registro enquanto a outra estava em segundo plano.
  // A leitura só sinaliza divergência. A trava final continua sendo a versão no PATCH e na confirmação.
  // A volta à aba fica anotada: com a tela ocupada ou sem rede naquele instante, a leitura acontece assim que puder.
  const returned = useRef(false);
  useEffect(() => {
    const mark = () => {
      returned.current = true;
    };
    window.addEventListener("focus", mark);
    document.addEventListener("visibilitychange", mark);
    return () => {
      window.removeEventListener("focus", mark);
      document.removeEventListener("visibilitychange", mark);
    };
  }, []);
  useEffect(() => {
    if (!sale || paused || saving || conflict) return;
    let live = true,
      timer: number | undefined;
    const inspect = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "hidden" || !navigator.onLine) return;
      timer = window.setTimeout(() => {
        if (writing.current) return;
        returned.current = false;
        void sales
          .get(sale.id)
          .then((current) => {
            if (live && !writing.current && (current.version !== sale.version || current.status !== "draft")) {
              setFailure({
                snapshot: saved.snapshot,
                error: new ProblemError(problemFromCode("resource.version_conflict")),
              });
            }
          })
          .catch(() => {
            // A indisponibilidade da leitura não é um conflito. Nenhuma gravação depende desta sondagem.
          });
      }, 100);
    };
    window.addEventListener("focus", inspect);
    document.addEventListener("visibilitychange", inspect);
    if (returned.current) inspect();
    return () => {
      live = false;
      window.clearTimeout(timer);
      window.removeEventListener("focus", inspect);
      document.removeEventListener("visibilitychange", inspect);
    };
  }, [sale, paused, saving, conflict, sales, saved.snapshot]);
  // Trocar o convênio troca os preços de propósito: não é a tabela que mudou.
  const sameTable = (sale?.agreement?.contractId ?? null) === (cart.agreement?.contractId ?? null);
  const priceChanged = !!sale?.items.some(
    (i) =>
      sameTable &&
      cart.rows.some((r) => r.itemKind === i.itemKind && r.itemId === i.itemId) &&
      prices.some((p) => p.itemKind === i.itemKind && p.itemId === i.itemId && p.price !== i.listPrice),
  );
  const input = quote.input;
  const save = useCallback(
    async (force = false) => {
      if (writing.current || conflict) return;
      if (sale && !changed && !priceChanged && !force) return sale;
      const attempt = failure?.uncertain ?? (input && { input, key: idempotencyKey(), snapshot });
      if (!attempt) return;
      writing.current = true;
      setSaving(true);
      try {
        const { payerPersonId, items, saleDiscount, notes, agreement } = attempt.input;
        const data = sale
          ? await sales.update(sale.id, {
              version: sale.version,
              payerPersonId,
              items,
              saleDiscount,
              notes,
              ...(agreement !== undefined && { agreement }),
            })
          : await createDraft(session, attempt.input, attempt.key);
        if (!live.current) return;
        setSaved({ sale: data, snapshot: attempt.snapshot });
        setFailure(undefined);
        if (!sale && window.location.pathname.endsWith("/vendas/nova")) {
          // Só o identificador do rascunho já gravado. Nenhum cadastro ou item em armazenamento local.
          try {
            // As doses de pacote já escolhidas (ADR-0063) seguem no endereço, também só por identificador.
            const used = new URLSearchParams(window.location.search).get(USED);
            window.history.replaceState(
              null,
              "",
              withUsed(window.location.pathname + "?rascunho=" + data.id, readUsed(used)),
            );
          } catch {
            // Alguns navegadores bloqueiam o histórico. O id da API e a recuperação pelo balcão continuam válidos.
          }
        }
        return data;
      } catch (error) {
        const uncertain = !sale && (!(error instanceof ProblemError) || error.status >= 500 || error.status === 408);
        if (live.current) setFailure({ error, snapshot: attempt.snapshot, uncertain: uncertain ? attempt : undefined });
      } finally {
        writing.current = false;
        if (live.current) setSaving(false);
      }
    },
    [changed, conflict, failure, priceChanged, sale, sales, input, session, snapshot],
  );
  useEffect(() => {
    if (!changed || saving || paused || failed || !input || priceChanged) return;
    const timer = window.setTimeout(() => {
      void save();
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [changed, saving, paused, failed, input, priceChanged, save]);
  /** (ADR-0063) O rascunho foi excluído nesta tela: o próximo item cria outro, em vez de gravar no que saiu. */
  const forget = useCallback(() => {
    setSaved({ sale: undefined, snapshot });
    setFailure(undefined);
  }, [snapshot]);
  return {
    sale,
    forget,
    saving,
    save,
    changed,
    priceChanged,
    conflict,
    error: failed ? failure?.error : undefined,
    uncertain: !!failure?.uncertain,
  };
}
