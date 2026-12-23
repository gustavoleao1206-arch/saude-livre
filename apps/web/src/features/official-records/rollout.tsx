"use client";
import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { useSession } from "@/lib/session/session-provider";

const Units = createContext<readonly string[]>([]);
const changed = "official-records-view-changed";

/** (ADR-0066) A tela nova na unidade ativa. */
export function OfficialRecordsProvider({ units, children }: { units: readonly string[]; children: ReactNode }) {
  return <Units.Provider value={units}>{children}</Units.Provider>;
}
function listen(onChange: () => void) {
  window.addEventListener(changed, onChange);
  return () => window.removeEventListener(changed, onChange);
}
/** A pessoa pode voltar à tela anterior: a escolha vale só nesta aba, para ela, e não muda nenhum envio. */
export function useOfficialRecordsView() {
  const units = useContext(Units);
  const s = useSession();
  const available = !!s.activeUnitId && units.includes(s.activeUnitId);
  const key = ["official-records-view", s.tenant.id, s.user.id, s.activeUnitId].join(".");
  const classic = useSyncExternalStore(
    listen,
    () => {
      try {
        return sessionStorage.getItem(key) === "classic";
      } catch {
        return false;
      }
    },
    () => false,
  );
  return {
    available,
    enabled: available && !classic,
    toggle: () => {
      try {
        if (classic) sessionStorage.removeItem(key);
        else sessionStorage.setItem(key, "classic");
        window.dispatchEvent(new Event(changed));
      } catch {
        window.alert("Não foi possível salvar a preferência neste navegador.");
      }
    },
  };
}
