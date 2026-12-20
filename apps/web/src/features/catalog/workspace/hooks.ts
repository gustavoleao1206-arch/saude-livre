"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { createCatalogWorkspaceData } from "./data";

export function useCatalogWorkspace() {
  const session = useSession();
  return useMemo(() => createCatalogWorkspaceData(session), [session]);
}

type Page<T> = Pick<C.CatalogVaccinePage, "nextCursor" | "total" | "sources" | "blockedBy" | "manufacturers"> & {
  items: T[];
};
interface ListState<T> {
  loader?: unknown;
  turn?: string;
  page?: Page<T>;
  error?: unknown;
  moreError?: unknown;
  more?: boolean;
}
/**
 * A lista paginada no servidor. A resposta de uma consulta antiga é descartada, uma página repetida não duplica itens e
 * a atualização depois de salvar (`revision`) recarrega as mesmas páginas, sem perder o lugar. Enquanto a consulta nova
 * não chega, o resultado anterior fica na tela (`stale`). Trocar de modo, unidade ou usuário remonta o componente, e
 * nada do contexto anterior sobra.
 */
export function useCatalogList<T extends { id: string }>(
  loader: (cursor?: string) => Promise<Page<T>>,
  revision: number,
  initialCount = 0,
) {
  const [retry, setRetry] = useState(0);
  const turn = `${revision}.${retry}`;
  const [state, setState] = useState<ListState<T>>({});
  const progress = useRef<{ loader?: unknown; count: number }>({ count: initialCount });
  const current = useRef<unknown>(null);
  useEffect(() => {
    let live = true;
    const token = {};
    current.current = token;
    // A mesma consulta volta com as páginas que já estavam abertas; uma consulta nova começa do início.
    const { loader: last, count } = progress.current;
    const target = !last || last === loader ? count : 0;
    progress.current = { loader, count: target };
    async function load() {
      let page = await loader();
      while (live && page.nextCursor && page.items.length < target) {
        const next = await loader(page.nextCursor);
        page = { ...next, items: merge(page.items, next.items) };
      }
      return page;
    }
    load().then(
      (page) => {
        if (!live) return;
        progress.current = { loader, count: page.items.length };
        setState({ loader, turn, page });
      },
      (error: unknown) => {
        if (live) setState((s) => ({ loader, turn, error, page: s.loader === loader ? s.page : undefined }));
      },
    );
    return () => {
      live = false;
    };
  }, [loader, turn]);
  const settled = state.loader === loader && state.turn === turn;
  async function more() {
    const cursor = state.page?.nextCursor;
    if (!settled || !cursor || state.more) return;
    const token = current.current;
    setState((s) => ({ ...s, more: true, moreError: undefined }));
    try {
      const next = await loader(cursor);
      if (current.current !== token) return;
      const items = merge(state.page!.items, next.items);
      progress.current = { loader, count: items.length };
      setState((s) => ({ ...s, more: false, page: { ...next, items } }));
    } catch (moreError) {
      if (current.current === token) setState((s) => ({ ...s, more: false, moreError }));
    }
  }
  return {
    page: state.page,
    /** O que está na tela ainda é da consulta anterior. */
    stale: !settled && !!state.page,
    loading: !settled && !state.page,
    error: settled ? state.error : undefined,
    moreError: state.moreError,
    loadingMore: !!state.more,
    more,
    reload: useCallback(() => setRetry((r) => r + 1), []),
  };
}
/** Uma leitura da ficha. Mantém o que já estava na tela ao atualizar e descarta a resposta de outro item. */
export function useSection<T>(loader: () => Promise<T>, revision: number) {
  const [retry, setRetry] = useState(0);
  const turn = `${revision}.${retry}`;
  const [state, setState] = useState<{ loader?: unknown; turn?: string; data?: T; error?: unknown }>({});
  useEffect(() => {
    let live = true;
    loader().then(
      (data) => {
        if (live) setState({ loader, turn, data });
      },
      (error: unknown) => {
        if (live) setState((s) => ({ loader, turn, error, data: s.loader === loader ? s.data : undefined }));
      },
    );
    return () => {
      live = false;
    };
  }, [loader, turn]);
  const same = state.loader === loader;
  return {
    data: same ? state.data : undefined,
    error: same && state.turn === turn ? state.error : undefined,
    loading: !same,
    reload: useCallback(() => setRetry((r) => r + 1), []),
  };
}
function merge<T extends { id: string }>(old: T[], next: T[]): T[] {
  const seen = new Set(old.map((i) => i.id));
  return [...old, ...next.filter((i) => !seen.has(i.id))];
}

/**
 * O lugar na lista (quantos itens e a rolagem) de cada endereço, para voltar da ficha ou de outro módulo ao mesmo
 * ponto. Fica só na memória da página e separado por rede, pessoa e unidade.
 */
const places = new Map<string, { count: number; top: number }>();
const returns = new Map<string, string>();
const owner = (s: C.SessionContext) => [s.tenant.id, s.user.id, s.activeUnitId].join(".");
export const placeKey = (session: C.SessionContext, query: object) => `${owner(session)}|${JSON.stringify(query)}`;
export const placeOf = (key: string) => places.get(key);
export function rememberPlace(key: string, place: { count: number; top: number }) {
  if (places.size > 40) places.delete(places.keys().next().value!);
  places.set(key, place);
}
export const rememberReturn = (session: C.SessionContext, href: string) => returns.set(owner(session), href);
/** O último endereço do catálogo nesta unidade, para o "Voltar ao catálogo" das telas de destino. */
export const catalogReturn = (session: C.SessionContext) => returns.get(owner(session)) ?? "/catalogo";

/**
 * Devolve o foco a quem abriu a janela. A ficha e a comparação abrem pelo endereço, sem um gatilho que o Radix conheça;
 * se quem abriu já saiu da tela (um item de menu, por exemplo), o foco vai para `fallback`.
 */
export function useReturnFocus(fallback: string) {
  const opener = useRef<Element>(null);
  return {
    onOpenAutoFocus: () => {
      opener.current ??= document.activeElement;
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      const from = opener.current;
      const target = from?.isConnected && from !== document.body ? from : document.querySelector(fallback);
      if (target instanceof HTMLElement) target.focus({ preventScroll: true });
    },
  };
}
