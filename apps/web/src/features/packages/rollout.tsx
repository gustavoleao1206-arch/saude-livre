"use client";
import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { useSession } from "@/lib/session/session-provider";

const view = createContext({ available: false, enabled: false, toggle: () => {} });
const changed = "package-view-changed";
function listen(notify: () => void) {
  window.addEventListener(changed, notify);
  return () => window.removeEventListener(changed, notify);
}
export function PackageProvider({ units, children }: { units: string[]; children: ReactNode }) {
  const s = useSession();
  const available = !!s.activeUnitId && units.includes(s.activeUnitId);
  const key = ["package-view", s.tenant.id, s.user.id, s.activeUnitId].join(".");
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
  function toggle() {
    if (!available || !window.dispatchEvent(new Event("package-view-will-change", { cancelable: true }))) return;
    try {
      if (classic) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, "classic");
      window.dispatchEvent(new Event(changed));
    } catch {
      window.alert("Não foi possível alterar a visualização nesta aba.");
    }
  }
  return <view.Provider value={{ available, enabled: available && !classic, toggle }}>{children}</view.Provider>;
}
export function usePackageView() {
  return useContext(view);
}
export function usePackageWorkspace() {
  return usePackageView().enabled;
}
