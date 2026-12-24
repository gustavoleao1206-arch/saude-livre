"use client";
import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { useSession } from "@/lib/session/session-provider";

const Units = createContext<readonly string[]>([]);
const changed = "vaccination-room-view-changed";

/** (ADR-0074) As unidades da sessão com a sala por atendimento ligada. */
export function RoomUnitsProvider({ units, children }: { units: readonly string[]; children: ReactNode }) {
  return <Units.Provider value={units}>{children}</Units.Provider>;
}
function listen(onChange: () => void) {
  window.addEventListener(changed, onChange);
  return () => window.removeEventListener(changed, onChange);
}
/**
 * A sala nova na unidade ativa. Voltar à Central anterior vale só nesta aba e para esta pessoa: o atendimento, a aplicação e a
 * transferência ficam nas mesmas tabelas, e nada se perde.
 */
export function useRoomView() {
  const units = useContext(Units);
  const s = useSession();
  const available = !!s.activeUnitId && units.includes(s.activeUnitId);
  const key = ["vaccination-room-view", s.tenant.id, s.user.id, s.activeUnitId].join(".");
  const previous = useSyncExternalStore(
    listen,
    () => {
      try {
        return sessionStorage.getItem(key) === "previous";
      } catch {
        return false;
      }
    },
    () => false,
  );
  return {
    available,
    enabled: available && !previous,
    toggle: () => {
      try {
        if (previous) sessionStorage.removeItem(key);
        else sessionStorage.setItem(key, "previous");
        window.dispatchEvent(new Event(changed));
      } catch {
        window.alert("Não foi possível salvar a preferência neste navegador.");
      }
    },
  };
}
