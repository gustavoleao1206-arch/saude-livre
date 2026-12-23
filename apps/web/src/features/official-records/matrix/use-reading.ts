"use client";
import { useCallback, useEffect, useState } from "react";
import { ProblemError } from "@/lib/api/problem";

interface State<T> {
  loader?: unknown;
  revision: number;
  data?: T;
  last?: T;
  error?: unknown;
}
const denied = (error: unknown) => error instanceof ProblemError && error.code === "access.forbidden";

/**
 * Uma leitura que se repete sem perder o que já estava na tela. A falha continua à vista até uma leitura nova dar certo, e
 * os dados anteriores ficam, para a tela dizer que estão desatualizados. `last` é a última resposta de qualquer filtro:
 * serve ao que não depende dele. Quem perdeu a permissão não continua vendo o que já tinha lido.
 */
export function useReading<T>(loader: () => Promise<T>) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<State<T>>({ revision: -1 });
  useEffect(() => {
    let live = true;
    loader().then(
      (data) => {
        if (live) setState({ loader, revision, data, last: data });
      },
      (error: unknown) => {
        if (!live) return;
        setState((s) =>
          denied(error)
            ? { loader, revision, error }
            : { loader, revision, error, data: s.loader === loader ? s.data : undefined, last: s.last },
        );
      },
    );
    return () => {
      live = false;
    };
  }, [loader, revision]);
  const same = state.loader === loader;
  return {
    data: same ? state.data : undefined,
    last: state.last,
    error: same ? state.error : undefined,
    loading: !same || state.revision !== revision,
    /** Sobe a cada releitura: diz se a que está em curso é a que a pessoa pediu. */
    revision,
    reload: useCallback(() => setRevision((r) => r + 1), []),
  };
}
