"use client";
import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { useSession } from "@/lib/session/session-provider";

/**
 * Ativação por unidade do catálogo novo (ADR-0060), como a central do estoque: `CATALOG_WORKSPACE_UNITS` diz em quais
 * unidades ele aparece, e cada pessoa pode voltar ao anterior no próprio navegador. As duas telas gravam nas mesmas
 * rotas, então trocar de uma para a outra não perde nada.
 */
const rollout = createContext({ enabled: false, available: false, toggle: () => {} });
const changed = "catalog-view-changed";
function listen(onChange: () => void) {
  window.addEventListener(changed, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(changed, onChange);
    window.removeEventListener("storage", onChange);
  };
}
export function CatalogViewProvider({ units, children }: { units: readonly string[]; children: ReactNode }) {
  const s = useSession();
  const available = !!s.activeUnitId && units.includes(s.activeUnitId);
  const key = ["catalog-view", s.tenant.id, s.user.id, s.activeUnitId].join(".");
  // Quem só vende não tem o catálogo anterior: para essa pessoa, a preferência não vale.
  const hasClassic = s.permissions.includes("stock.read");
  const classic = useSyncExternalStore(
    listen,
    () => {
      try {
        return localStorage.getItem(key) === "classic";
      } catch {
        return false;
      }
    },
    () => false,
  );
  const toggle = () => {
    try {
      if (classic) localStorage.removeItem(key);
      else localStorage.setItem(key, "classic");
      window.dispatchEvent(new Event(changed));
    } catch {
      window.alert("Não foi possível salvar a preferência neste navegador.");
    }
  };
  return (
    <rollout.Provider value={{ enabled: available && !(classic && hasClassic), available, toggle }}>
      {children}
    </rollout.Provider>
  );
}
export function useCatalogView() {
  return useContext(rollout);
}
