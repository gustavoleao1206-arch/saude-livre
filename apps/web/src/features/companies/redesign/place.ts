"use client";
import { useEffect, useRef, useState } from "react";
import { useSession } from "@/lib/session/session-provider";

/*
 * A volta à lista: os filtros, as páginas já abertas e a altura em que a pessoa estava. Fica só na memória da página, por
 * unidade; some ao recarregar ou sair.
 */
interface Place {
  top: number;
  count: number;
}
const places = new Map<string, Place>();
const queries = new Map<string, string>();

function useKey(name: string) {
  const s = useSession();
  return [s.tenant.id, s.user.id, s.activeUnitId, name].join(":");
}
/** O endereço da lista com os filtros de quando a pessoa saiu dela. */
export function useListHref(path: string) {
  return `${path}${queries.get(useKey(path)) ?? ""}`;
}

interface ListLike {
  items: readonly unknown[];
  busy: boolean;
  error?: unknown;
  next: string | null;
  more: () => void;
}
/** Guarda onde a lista estava ao abrir uma ficha e volta para lá uma vez, com as mesmas páginas carregadas. */
export function useListPlace(path: string, list: ListLike, search: string) {
  const key = useKey(path);
  const [start] = useState(() => places.get(key));
  const pending = useRef(start);
  useEffect(() => {
    queries.set(key, search ? `?${search}` : "");
  }, [key, search]);
  useEffect(() => {
    const place = pending.current;
    if (!place || list.busy) return;
    if (!list.error && list.next && list.items.length < place.count) {
      list.more();
      return;
    }
    pending.current = undefined;
    places.delete(key);
    window.scrollTo({ top: place.top });
  });
  return () => places.set(key, { top: window.scrollY, count: list.items.length });
}
