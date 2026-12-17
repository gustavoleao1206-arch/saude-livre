"use client";
import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { useSession } from "@/lib/session/session-provider";
const rollout = createContext({ enabled: false, available: false, toggle: () => {} });
const changed = "stock-view-changed";
function listen(onChange: () => void) {
  window.addEventListener(changed, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(changed, onChange);
    window.removeEventListener("storage", onChange);
  };
}
export function WorkspaceProvider({ units, children }: { units: string[]; children: ReactNode }) {
  const s = useSession();
  const available = !!s.activeUnitId && units.includes(s.activeUnitId);
  const key = ["stock-view", s.tenant.id, s.user.id, s.activeUnitId].join(".");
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
  return <rollout.Provider value={{ enabled: available && !classic, available, toggle }}>{children}</rollout.Provider>;
}
export function useWorkspace() {
  return useContext(rollout);
}
