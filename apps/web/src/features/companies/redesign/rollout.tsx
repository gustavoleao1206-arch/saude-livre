"use client";
import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { useSession } from "@/lib/session/session-provider";

const Units = createContext<readonly string[]>([]);
const changed = "companies-view-changed";

/** (ADR-0067) Fica em volta das telas: Empresas e contratos e o convênio na venda seguem a unidade ativa. */
export function CompaniesUnitsProvider({ units, children }: { units: readonly string[]; children: ReactNode }) {
  return <Units.Provider value={units}>{children}</Units.Provider>;
}
function listen(onChange: () => void) {
  window.addEventListener(changed, onChange);
  return () => window.removeEventListener(changed, onChange);
}
/** A unidade ativa tem as telas novas? A volta à tela anterior não muda isso. */
export function useCompaniesRedesign() {
  const units = useContext(Units);
  const { activeUnitId } = useSession();
  return !!activeUnitId && units.includes(activeUnitId);
}
/**
 * A tela nova na unidade ativa. A pessoa pode voltar à tela anterior: a escolha vale só nesta aba, para ela, e não muda
 * nenhum dado.
 */
export function useCompaniesView() {
  const available = useCompaniesRedesign();
  const s = useSession();
  const key = ["companies-view", s.tenant.id, s.user.id, s.activeUnitId].join(".");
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
