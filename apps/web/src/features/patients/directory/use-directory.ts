"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type * as C from "@sl/contracts";
import { usePatients } from "../shared";
import type { Criteria } from "./criteria";

const keyOf = (c: Criteria) => JSON.stringify([c.search, c.page, c.pageSize, c.status, c.initial, c.registeredUnitId]);
/** Os filtros, sem o termo: enquanto só ele muda, as linhas de antes ficam apagadas até a resposta. */
const filtersOf = (c: Criteria) => keyOf({ ...c, search: "" });

type Result = { key?: string; filters?: string; revision?: number; data?: C.PatientDirectoryPage; error?: unknown };

/**
 * (ADR-0073) A página da lista para estes critérios. Só a resposta do pedido atual vale: a de um critério anterior é
 * descartada, mesmo que chegue depois. `initial` é a página que a pessoa deixou ao abrir a ficha: aparece na hora e é
 * conferida de novo em segundo plano.
 */
export function useDirectory(criteria: Criteria, enabled: boolean, initial?: C.PatientDirectoryPage) {
  const api = usePatients();
  const key = keyOf(criteria);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Result>(() =>
    initial ? { key, filters: filtersOf(criteria), data: initial } : {},
  );
  const request = useRef<{ api: typeof api; id: string; page: Promise<C.PatientDirectoryPage> }>(undefined);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const id = `${key} ${revision}`;
    const { search, ...query } = criteria;
    if (request.current?.api !== api || request.current.id !== id)
      request.current = { api, id, page: api.directory({ ...query, ...(search ? { query: search } : {}) }) };
    const filters = filtersOf(criteria);
    request.current.page.then(
      (data) => {
        if (live) setResult({ key, filters, revision, data });
      },
      (error: unknown) => {
        // A falha não apaga a mesma lista já à vista (a volta da ficha), e nunca mostra a de outro critério.
        if (live)
          setResult((previous) => ({
            key,
            filters,
            revision,
            data: previous.key === key ? previous.data : undefined,
            error,
          }));
      },
    );
    return () => {
      live = false;
    };
  }, [api, criteria, enabled, key, revision]);
  const settled = result.key === key && result.revision === revision;
  const mine = result.key === key;
  return {
    /** A resposta destes critérios chegou (com a página ou com a falha). */
    settled: enabled && settled,
    page: enabled && mine ? result.data : undefined,
    /** As linhas da busca anterior, com os mesmos filtros: só para a tela não piscar enquanto a resposta vem. */
    previous: enabled && !mine && result.filters === filtersOf(criteria) ? result.data : undefined,
    error: enabled && settled ? result.error : undefined,
    reload: useCallback(() => setRevision((n) => n + 1), []),
  };
}
