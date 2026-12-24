"use client";
// O único ponto em que a Central lê a fila do DataSUS (ADR-0068). A fila, as regras e as telas do envio são da área de
// Envios (`/aplicacoes/envios`): aqui só se mostra a contagem que ela já calcula e o atalho para resolver.
import { useCallback, useMemo } from "react";
import { useLoad } from "@/features/purchases/shared";
import { useSession } from "@/lib/session/session-provider";
import { createApplicationsData } from "../data";

export const OFFICIAL_HREF = "/aplicacoes/envios";

/** Registros da unidade ativa ainda sem confirmação de envio. Nulo para quem não lê aplicações. */
export function useOfficialPending(on = true) {
  const session = useSession();
  const api = useMemo(() => createApplicationsData(session), [session]);
  const allowed = on && session.permissions.includes("applications.read");
  const state = useLoad(
    useCallback(async () => {
      if (!allowed) return null;
      const s = await api.officialRecordSummary();
      return {
        pending: s.pending + s.processing + s.error,
        errors: s.error,
        late: s.late,
        off: s.provider === "disabled",
      };
    }, [allowed, api]),
  );
  return { allowed, ...state };
}
