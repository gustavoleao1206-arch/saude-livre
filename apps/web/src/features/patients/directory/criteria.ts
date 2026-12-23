"use client";
import { useEffect, useEffectEvent, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useSession } from "@/lib/session/session-provider";
import { defaults, listParams, readListParams, type ListQuery } from "../full-list";
import { recallList } from "./memory";

export type Criteria = ListQuery & { search: string };

const write = (query: ListQuery, tab: "todos" | "buscar" = "todos") =>
  // Só filtros no endereço, e sem voltar ao servidor: o `replaceState` do navegador já atualiza o roteador do Next.
  window.history.replaceState(null, "", `/pacientes?${listParams(query, tab)}`);

/**
 * (ADR-0073) A busca e os filtros da lista, num estado só: mudam juntos e geram um pedido só. O endereço acompanha os
 * filtros (nunca o termo) e continua valendo como link; quem volta da ficha encontra também o termo.
 */
export function useCriteria() {
  const params = useSearchParams();
  const session = useSession();
  const current = params.toString();
  const { tab, query } = readListParams(params, session);
  const [criteria, setCriteria] = useState<Criteria>(() => ({
    ...query,
    search: recallList(session, current)?.search ?? "",
  }));
  /** Muda quando o endereço manda na tela já aberta (o item do menu, por exemplo): a lista recomeça. */
  const [entry, setEntry] = useState(0);
  const follow = useEffectEvent((address: string) => {
    // Um endereço mais novo já foi escrito: este ficou para trás.
    if (window.location.search.slice(1) !== address || address === listParams(criteria, tab)) return;
    const next = query;
    write(next, tab);
    if (!criteria.search && listParams(next, tab) === listParams(criteria, tab)) return;
    setCriteria({ ...next, search: "" });
    setEntry((n) => n + 1);
  });
  // O endereço é de fora do React: muda pelo menu, por um link ou pelo Voltar do navegador.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => follow(current), [current]);

  function change(patch: Partial<Criteria>) {
    // Qualquer critério novo começa pela página 1.
    const next = { ...criteria, page: 1, ...patch };
    setCriteria(next);
    write(next);
  }
  return {
    criteria,
    change,
    clear: () => change({ ...defaults, initial: undefined, registeredUnitId: undefined, search: "" }),
    advanced: tab === "buscar",
    entry,
    params: listParams(criteria, "todos"),
  };
}
export const isFiltered = (c: Criteria) =>
  !!c.registeredUnitId || !!c.initial || c.status !== defaults.status || c.pageSize !== defaults.pageSize;
