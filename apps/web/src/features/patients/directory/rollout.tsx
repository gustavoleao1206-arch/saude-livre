"use client";
import { createContext, useContext, useEffect, type ReactNode } from "react";
import { useSession } from "@/lib/session/session-provider";
import { forgetList, listHref } from "./memory";

const Units = createContext<readonly string[]>([]);

/** (ADR-0073) A lista de Pacientes muda conforme a unidade ativa. Ao sair da área logada, a memória da lista some. */
export function PatientListProvider({ units, children }: { units: readonly string[]; children: ReactNode }) {
  const { user } = useSession();
  useEffect(() => forgetList, [user.id]);
  return <Units.Provider value={units}>{children}</Units.Provider>;
}
export function usePatientListRedesign() {
  const units = useContext(Units);
  const { activeUnitId } = useSession();
  return !!activeUnitId && units.includes(activeUnitId);
}
/** O caminho de volta para Pacientes: com a lista nova, volta à busca, aos filtros e ao paciente de onde se saiu. */
export function usePatientsHref() {
  const session = useSession();
  return usePatientListRedesign() ? listHref(session) : "/pacientes";
}
