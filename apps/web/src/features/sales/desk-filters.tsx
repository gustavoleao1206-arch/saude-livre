"use client";
import { createContext, useContext, useState, type ReactNode, type Dispatch, type SetStateAction } from "react";
import type { Filters } from "./desk-model";
import { useSession } from "@/lib/session/session-provider";

type View = {
  filters: Filters;
  focus?: string;
  advanced?: boolean;
  /** Próximo atendimento (ADR-0063): a volta ao balcão põe o foco na busca. */
  search?: boolean;
};
const Memory = createContext<[View, Dispatch<SetStateAction<View>>] | null>(null);
function SessionFilters({ children }: { children: ReactNode }) {
  const state = useState<View>({ filters: {} });
  return <Memory.Provider value={state}>{children}</Memory.Provider>;
}
// Mantém a busca apenas em memória. A troca de identidade, unidade ou papel descarta tudo.
export function DeskMemory({ children }: { children: ReactNode }) {
  const s = useSession();
  return (
    <SessionFilters key={[s.tenant.id, s.activeUnitId, s.user.id, ...s.permissions, ...s.networkPermissions].join(".")}>
      {children}
    </SessionFilters>
  );
}
export function useQueueFilters() {
  const local = useState<View>({ filters: {} });
  return useContext(Memory) ?? local;
}
