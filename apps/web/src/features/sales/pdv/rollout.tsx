"use client";
import { createContext, useContext, type ReactNode } from "react";
import { useSession } from "@/lib/session/session-provider";

const Units = createContext<readonly string[]>([]);

/** (ADR-0063) Fica em volta do menu e das telas: os dois mudam juntos quando a unidade ativa tem o PDV. */
export function PdvUnitsProvider({ units, children }: { units: readonly string[]; children: ReactNode }) {
  return <Units.Provider value={units}>{children}</Units.Provider>;
}
/** O PDV está ligado na unidade ativa. A "Visão clássica" de cada pessoa é tratada em `useDeskView`. */
export function usePdvAvailable() {
  const units = useContext(Units);
  const { activeUnitId } = useSession();
  return !!activeUnitId && units.includes(activeUnitId);
}
