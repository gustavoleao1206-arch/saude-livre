"use client";
import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { DeskMemory } from "./desk-filters";
import { useSession } from "@/lib/session/session-provider";
const rollout = createContext({ enabled: false, available: false, toggle: () => {} });
const changed = "sales-view-changed";
function listen(onChange: () => void) {
  window.addEventListener(changed, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(changed, onChange);
    window.removeEventListener("storage", onChange);
  };
}
export function DeskProvider({ units, children }: { units: string[]; children: ReactNode }) {
  const s = useSession();
  const available = !!s.activeUnitId && units.includes(s.activeUnitId);
  const key = ["sales-view", s.tenant.id, s.user.id, s.activeUnitId].join(".");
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
  const toggle = () => {
    if (!window.dispatchEvent(new Event("sales-view-will-change", { cancelable: true }))) return;
    try {
      if (classic) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, "classic");
      window.dispatchEvent(new Event(changed));
    } catch {
      window.alert("Não foi possível salvar a preferência neste navegador.");
    }
  };
  return (
    <rollout.Provider value={{ enabled: available && !classic, available, toggle }}>
      <DeskMemory>{children}</DeskMemory>
    </rollout.Provider>
  );
}
export function useDeskView() {
  return useContext(rollout);
}
export function useFrontDesk() {
  return useDeskView().enabled;
}
