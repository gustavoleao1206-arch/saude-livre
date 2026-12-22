"use client";
import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { useSession } from "@/lib/session/session-provider";

const Units = createContext<readonly string[]>([]);
const changed = "finance-view-changed";

/** (ADR-0064) Fica em volta do menu e das telas: os dois mudam juntos quando a unidade ativa tem a tela nova. */
export function FinanceUnitsProvider({ units, children }: { units: readonly string[]; children: ReactNode }) {
  return <Units.Provider value={units}>{children}</Units.Provider>;
}
function listen(onChange: () => void) {
  window.addEventListener(changed, onChange);
  return () => window.removeEventListener(changed, onChange);
}
/**
 * A tela nova na unidade ativa. A pessoa pode voltar à tela anterior: a escolha vale só nesta aba, para ela, e não muda
 * nenhum dado.
 */
export function useFinanceView() {
  const units = useContext(Units);
  const s = useSession();
  const available = !!s.activeUnitId && units.includes(s.activeUnitId);
  const key = ["finance-view", s.tenant.id, s.user.id, s.activeUnitId].join(".");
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
export const useFinanceWorkspace = () => useFinanceView().enabled;
/** Nas telas novas o CRM se chama "sistema"; na anterior, o texto fica como era. */
export const useSystemName = () => (useFinanceWorkspace() ? "sistema" : "CRM");
