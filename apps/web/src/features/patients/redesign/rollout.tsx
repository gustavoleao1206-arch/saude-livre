"use client";
import { createContext, useContext, type ReactNode } from "react";
import { useSession } from "@/lib/session/session-provider";

const Units = createContext<readonly string[]>([]);

/** (ADR-0065) A ficha, a contratação e o termo mudam juntos, conforme a unidade ativa. */
export function PatientRedesignProvider({ units, children }: { units: readonly string[]; children: ReactNode }) {
  return <Units.Provider value={units}>{children}</Units.Provider>;
}
export function usePatientRedesign() {
  const units = useContext(Units);
  const { activeUnitId } = useSession();
  return !!activeUnitId && units.includes(activeUnitId);
}
