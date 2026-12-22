"use client";
import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { DeskMemory } from "./desk-filters";
import { useSession } from "@/lib/session/session-provider";
import { usePdvAvailable } from "./pdv/rollout";
const rollout = createContext({ enabled: false, available: false, pdv: false, toggle: () => {} });
const changed = "sales-view-changed";
function listen(onChange: () => void) {
  window.addEventListener(changed, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(changed, onChange);
    window.removeEventListener("storage", onChange);
  };
}
/** A "Visão clássica" desta pessoa na unidade ativa, guardada só nesta aba. */
function useClassicView() {
  const s = useSession();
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
  return { key, classic };
}
/** (ADR-0063) O PDV para o menu e a busca geral, que ficam fora do provedor: a visão clássica traz os itens de volta. */
export function usePdvMenu() {
  const { classic } = useClassicView();
  return usePdvAvailable() && !classic;
}
export function DeskProvider({ units, children }: { units: string[]; children: ReactNode }) {
  const s = useSession();
  const available = !!s.activeUnitId && units.includes(s.activeUnitId);
  const pdvAvailable = usePdvAvailable();
  const { key, classic } = useClassicView();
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
    <rollout.Provider
      value={{ enabled: available && !classic, available, pdv: available && pdvAvailable && !classic, toggle }}
    >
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
/** (ADR-0063) Vender, receber e encaminhar no mesmo atendimento. Na "Visão clássica", vale a tela anterior. */
export function usePdv() {
  return useDeskView().pdv;
}
