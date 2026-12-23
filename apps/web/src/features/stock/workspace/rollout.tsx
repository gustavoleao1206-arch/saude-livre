"use client";
import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { useSession } from "@/lib/session/session-provider";
/** A tela do estoque em uso: a nova (ADR-0061), a central anterior (ADR-0045) ou a clássica. */
export type StockView = "redesign" | "central" | "classic";
const rollout = createContext<{
  enabled: boolean;
  available: boolean;
  redesignAvailable: boolean;
  redesign: boolean;
  receiving: boolean;
  toggle: () => void;
  show: (view: StockView) => void;
}>({
  enabled: false,
  available: false,
  /** A unidade já tem a tela nova; sem ela, a central continua como estava. */
  redesignAvailable: false,
  redesign: false,
  /** O recebimento de vacinas novo (ADR-0070), dentro da tela nova do estoque. */
  receiving: false,
  toggle: () => {},
  show: () => {},
});
const changed = "stock-view-changed";
function listen(onChange: () => void) {
  window.addEventListener(changed, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(changed, onChange);
    window.removeEventListener("storage", onChange);
  };
}
export function WorkspaceProvider({
  units,
  redesign = [],
  receiving = [],
  children,
}: {
  units: string[];
  /** As unidades com a tela nova. Vale só onde a central também está liberada. */
  redesign?: string[];
  /** As unidades com o recebimento novo. Vale só para quem está na tela nova do estoque. */
  receiving?: string[];
  children: ReactNode;
}) {
  const s = useSession();
  const available = !!s.activeUnitId && units.includes(s.activeUnitId);
  const redesignAvailable = available && redesign.includes(s.activeUnitId!);
  const key = ["stock-view", s.tenant.id, s.user.id, s.activeUnitId].join(".");
  // Sem preferência gravada, a pessoa vê a tela mais nova liberada para a unidade.
  const chosen = useSyncExternalStore(
    listen,
    () => {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    () => null,
  );
  const enabled = available && chosen !== "classic";
  const redesigned = enabled && redesignAvailable && chosen !== "central";
  const show = (view: StockView) => {
    try {
      if (view === "classic" || (view === "central" && redesignAvailable)) localStorage.setItem(key, view);
      else localStorage.removeItem(key);
      window.dispatchEvent(new Event(changed));
    } catch {
      window.alert("Não foi possível salvar a preferência neste navegador.");
    }
  };
  return (
    <rollout.Provider
      value={{
        enabled,
        available,
        redesignAvailable,
        redesign: redesigned,
        receiving: redesigned && receiving.includes(s.activeUnitId!),
        toggle: () => show(chosen === "classic" ? "redesign" : "classic"),
        show,
      }}
    >
      {children}
    </rollout.Provider>
  );
}
export function useWorkspace() {
  return useContext(rollout);
}
