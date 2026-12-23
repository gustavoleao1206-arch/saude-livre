"use client";
import { useCallback, useRef, useState } from "react";
import { useList } from "@/features/finance/workspace/use-list";

/**
 * A lista em páginas com as contagens da primeira página. A resposta atrasada de um filtro anterior não troca os números do
 * filtro atual, e a falha da consulta nova não deixa à vista a contagem da antiga. `scope` é a unidade da consulta: a contagem
 * de uma nunca fica na tela sob o nome da outra.
 */
export function useCountedList<T extends { id: string }, M>(
  load: (cursor?: string) => Promise<{ items: T[]; nextCursor: string | null; meta: M }>,
  scope: string | null,
) {
  const [answer, setAnswer] = useState<{ load: unknown; scope: string | null; meta: M }>();
  const turn = useRef(0);
  const loader = useCallback(
    async (cursor?: string) => {
      const mine = cursor ? null : ++turn.current;
      const page = await load(cursor);
      if (mine !== null && mine === turn.current) setAnswer({ load, scope, meta: page.meta });
      return page;
    },
    [load, scope],
  );
  const list = useList(loader);
  const fresh = answer?.load === load ? answer.meta : undefined;
  return {
    list,
    /** O que vale para a consulta que está na tela, e nada enquanto ela não responde. */
    fresh,
    /** Para as contagens das abas: enquanto a nova carrega, ficam as anteriores, sem piscar. */
    meta: fresh ?? (list.error === undefined && answer?.scope === scope ? answer.meta : undefined),
  };
}
