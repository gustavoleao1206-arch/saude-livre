"use client";
// Sessão do shell (integração C-04a, Claude). O `SessionContext` vem de GET /api/v1/me, buscado
// no servidor pelo layout do grupo (app) (`getSessionContext`). A troca de unidade chama
// PUT /api/v1/me/active-unit, mostra a nova unidade na hora (com as permissões dela) e revalida a
// página no servidor (`router.refresh()`).
import { createContext, useContext, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { SessionContext, SessionUnit } from "@sl/contracts";
import { toast } from "sonner";
import { problemMessage } from "@/lib/api/problem";
import { changeActiveUnit } from "./data";

const Session = createContext<SessionContext | null>(null);

type ActiveUnitState = {
  activeUnit: SessionUnit;
  setActiveUnit: (id: string) => Promise<void>;
  /** Troca de unidade em andamento. */
  pending: boolean;
};
const ActiveUnit = createContext<ActiveUnitState | null>(null);

export function SessionProvider({ session, children }: { session: SessionContext; children: ReactNode }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [changing, setChanging] = useState(false);
  // Resposta do PUT, válida só enquanto o servidor não entrega o contexto revalidado.
  const [override, setOverride] = useState<{ base: SessionContext; context: SessionContext } | null>(null);
  const current = override && override.base === session ? override.context : session;
  const activeUnit = current.units.find((unit) => unit.id === current.activeUnitId) ?? current.units[0]!;

  async function setActiveUnit(nextId: string) {
    const unit = current.units.find((item) => item.id === nextId);
    if (!unit || unit.id === activeUnit.id || changing) return;
    setChanging(true);
    try {
      const context = await changeActiveUnit(unit.id);
      setOverride({ base: session, context });
      toast.success(`Unidade alterada para ${unit.name}`);
      startRefresh(() => router.refresh());
    } catch (error) {
      toast.error(problemMessage(error));
    } finally {
      setChanging(false);
    }
  }

  return (
    <Session.Provider value={current}>
      <ActiveUnit.Provider value={{ activeUnit, setActiveUnit, pending: changing || refreshing }}>
        {children}
      </ActiveUnit.Provider>
    </Session.Provider>
  );
}

export function useSession() {
  const session = useContext(Session);
  if (!session) throw new Error("Sessão não disponível. Use SessionProvider.");
  return session;
}

export function useActiveUnit() {
  const unit = useContext(ActiveUnit);
  if (!unit) throw new Error("Unidade não disponível. Use SessionProvider.");
  return unit;
}
