"use client";
import { createContext, useContext } from "react";
import type * as C from "@sl/contracts";
import type { Context, Line, LineRef, SupplierState, Target } from "./model";
import type { Registry } from "./registry";

/** O que as etapas da conferência compartilham. */
export interface Desk {
  registry: Registry;
  ctx: Context;
  lines: Line[];
  supplier: SupplierState;
  /** Preço acima do pedido em mais de 5%, por posição do item; `null` = não deu para comparar. */
  prices: Map<number, boolean | null>;
  retryPrices: () => void;
  /** As apresentações da nota estão sendo procuradas. */
  matching: boolean;
  goTo: (target: Target) => void;
  openLine: (line: LineRef | null) => void;
  toConsumable: (index: number) => void;
  toVaccine: (index: number) => void;
  removeLine: (line: LineRef) => void;
  /** O que ficou fora da entrada e pode voltar: os itens da nota que saíram e as linhas retiradas agora. */
  outside: { key: string; title: string; restore: () => void }[];
}
export const DeskContext = createContext<Desk | null>(null);
export function useDesk(): Desk {
  const desk = useContext(DeskContext);
  if (!desk) throw new Error("useDesk fora da conferência");
  return desk;
}
export const byVaccine = (products: C.VaccineProduct[]) => {
  const groups = new Map<string, C.VaccineProduct[]>();
  for (const p of [...products].sort(
    (a, b) => a.vaccineName.localeCompare(b.vaccineName, "pt-BR") || a.tradeName.localeCompare(b.tradeName, "pt-BR"),
  ))
    groups.set(p.vaccineName, [...(groups.get(p.vaccineName) ?? []), p]);
  return [...groups];
};
