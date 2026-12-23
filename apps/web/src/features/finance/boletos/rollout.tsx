"use client";
import { createContext, useContext, type ReactNode } from "react";

const Units = createContext<readonly string[]>([]);

/** (ADR-0071) Vale nas duas telas do Financeiro, a nova e a anterior, nas unidades ligadas. */
export function BoletoUnitsProvider({ units, children }: { units: readonly string[]; children: ReactNode }) {
  return <Units.Provider value={units}>{children}</Units.Provider>;
}
/** A unidade da conta, não a ativa: quem é da rede abre contas de outra unidade. */
export const useBoletoLinking = (unitId: string | null | undefined) => {
  const units = useContext(Units);
  return !!unitId && units.includes(unitId);
};
