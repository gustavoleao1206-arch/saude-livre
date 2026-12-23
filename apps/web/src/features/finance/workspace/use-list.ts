"use client";
import { useCallback, useEffect, useRef, useState } from "react";

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
interface State<T> {
  loader?: unknown;
  items: T[];
  next: string | null;
  error?: unknown;
  busy: boolean;
}
/**
 * A lista em páginas. Depois de uma operação, `reload` busca de novo tudo o que já estava à vista, com os itens antigos na
 * tela até a resposta: a pessoa não perde o lugar. Uma consulta nova (outro filtro) começa do início.
 */
export function useList<T extends { id: string }>(loader: (cursor?: string) => Promise<Page<T>>) {
  const [state, setState] = useState<State<T>>({ items: [], next: null, busy: true });
  const [revision, setRevision] = useState(0);
  const run = useRef(0);
  const shown = useRef({ loader, count: 0 });
  useEffect(() => {
    const id = ++run.current;
    // Lido a cada volta: quem pediu mais linhas durante a atualização não as perde.
    const keep = () => (shown.current.loader === loader ? shown.current.count : 0);
    void (async () => {
      try {
        let page = await loader();
        let items = page.items;
        while (items.length < keep() && page.nextCursor) {
          page = await loader(page.nextCursor);
          items = [...items, ...page.items.filter((i) => !items.some((o) => o.id === i.id))];
        }
        if (run.current !== id) return;
        shown.current = { loader, count: items.length };
        setState({ loader, items, next: page.nextCursor, busy: false });
      } catch (error) {
        if (run.current !== id) return;
        setState((s) => ({
          loader,
          items: s.loader === loader ? s.items : [],
          next: s.loader === loader ? s.next : null,
          error,
          busy: false,
        }));
      }
    })();
  }, [loader, revision]);
  const same = state.loader === loader;
  const more = useCallback(async () => {
    const id = run.current;
    if (!state.next || state.busy || state.loader !== loader) return;
    // Se a lista se atualizar antes da resposta, a atualização já traz também a página pedida.
    shown.current = { loader, count: state.items.length + 1 };
    setState((s) => ({ ...s, busy: true, error: undefined }));
    try {
      const page = await loader(state.next);
      if (run.current !== id) return;
      setState((s) => {
        const items = [...s.items, ...page.items.filter((i) => !s.items.some((o) => o.id === i.id))];
        shown.current = { loader, count: items.length };
        return { loader, items, next: page.nextCursor, busy: false };
      });
    } catch (error) {
      if (run.current === id) setState((s) => ({ ...s, error, busy: false }));
    }
  }, [loader, state.items.length, state.next, state.busy, state.loader]);
  return {
    items: same ? state.items : [],
    next: same ? state.next : null,
    error: same ? state.error : undefined,
    busy: !same || state.busy,
    more: () => void more(),
    /** Busca de novo sem avisar "carregando": para a tela que se atualiza sozinha. */
    refresh: useCallback(() => setRevision((r) => r + 1), []),
    reload: useCallback(() => {
      setState((s) => ({ ...s, busy: true, error: undefined }));
      setRevision((r) => r + 1);
    }, []),
  };
}
