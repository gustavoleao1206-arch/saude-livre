"use client";
import { useEffect, useRef, useState } from "react";
import type * as C from "@sl/contracts";

const EVERY = 30_000;

/**
 * A tela se atualiza sozinha. A cada 30 segundos, com a aba à vista, busca só os totais; a lista (leitura auditada) volta
 * a ser lida apenas quando eles mostram que algo mudou. Devolve a hora de agora, para o prazo não ficar parado.
 */
export function useRefresh(
  overview: C.OfficialRecordOverview | undefined,
  load: { overview: () => void; list: () => void },
): Date {
  const [now, setNow] = useState(() => new Date());
  const actions = useRef(load);
  useEffect(() => {
    actions.current = load;
  });
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      setNow(new Date());
      actions.current.overview();
    };
    const timer = setInterval(tick, EVERY);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  const mark = overview && JSON.stringify([overview.revision, overview.counts, overview.late, overview.dueSoon]);
  const seen = useRef<string>(undefined);
  useEffect(() => {
    if (!mark) {
      // Outro recorte: a lista já recarrega por conta própria.
      seen.current = undefined;
      return;
    }
    if (seen.current && seen.current !== mark) actions.current.list();
    seen.current = mark;
  }, [mark]);
  return now;
}
