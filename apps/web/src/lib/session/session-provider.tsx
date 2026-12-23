"use client";
// Sessão do shell (integração C-04a, Claude). O `SessionContext` vem de GET /api/v1/me, buscado
// no servidor pelo layout do grupo (app) (`getSessionContext`). Como o layout não roda de novo numa
// navegação no cliente, cada página entrega o contexto que ela mesma validou (`requireSession`) por
// <SessionSync />, e o shell passa a mostrá-lo (permissões, unidades, nome). A troca de unidade
// chama PUT /api/v1/me/active-unit, mostra a nova unidade na hora (com as permissões dela) e
// revalida a página no servidor (`router.refresh()`).
import { createContext, useCallback, useContext, useEffect, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { SessionContext, SessionUnit } from "@sl/contracts";
import { toast } from "sonner";
import { problemMessage } from "@/lib/api/problem";
import { changeActiveUnit } from "./data";

const Session = createContext<SessionContext | null>(null);
const Sync = createContext<((context: SessionContext) => void) | null>(null);

type Pinned = { base: SessionContext; context: SessionContext };
const sameSession = (a: SessionContext, b: SessionContext) => a === b || JSON.stringify(a) === JSON.stringify(b);

type ActiveUnitState = {
  activeUnit: SessionUnit;
  /** Verdadeiro quando a unidade pedida ficou ativa: o que depende dela só continua assim. */
  setActiveUnit: (id: string) => Promise<boolean>;
  /** Troca de unidade em andamento. */
  pending: boolean;
};
const ActiveUnit = createContext<ActiveUnitState | null>(null);

export function SessionProvider({ session, children }: { session: SessionContext; children: ReactNode }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [changing, setChanging] = useState(false);
  // Contexto mais novo entregue por uma página (<SessionSync />), válido enquanto o layout não
  // entrega outro (reload ou `router.refresh()`).
  const [synced, setSynced] = useState<Pinned | null>(null);
  const base = synced && synced.base === session ? synced.context : session;
  // Resposta do PUT, válida só enquanto o servidor não entrega o contexto revalidado.
  const [override, setOverride] = useState<Pinned | null>(null);
  const current = override && override.base === base ? override.context : base;
  const sync = useCallback(
    (context: SessionContext) =>
      setSynced((previous) => {
        const known = previous && previous.base === session ? previous.context : session;
        return sameSession(known, context) ? previous : { base: session, context };
      }),
    [session],
  );
  const activeUnit = current.units.find((unit) => unit.id === current.activeUnitId) ?? current.units[0]!;

  async function setActiveUnit(nextId: string) {
    const unit = current.units.find((item) => item.id === nextId);
    if (!unit || unit.id === activeUnit.id || changing) return unit?.id === activeUnit.id;
    if (!window.dispatchEvent(new Event("unit-will-change", { cancelable: true }))) return false;
    setChanging(true);
    try {
      const context = await changeActiveUnit(unit.id);
      window.dispatchEvent(new Event("unit-did-change"));
      setOverride({ base, context });
      toast.success(`Unidade alterada para ${unit.name}`);
      startRefresh(() => router.refresh());
      return true;
    } catch (error) {
      toast.error(problemMessage(error));
      return false;
    } finally {
      setChanging(false);
    }
  }

  return (
    <Sync.Provider value={sync}>
      <Session.Provider value={current}>
        <ActiveUnit.Provider value={{ activeUnit, setActiveUnit, pending: changing || refreshing }}>
          {children}
        </ActiveUnit.Provider>
      </Session.Provider>
    </Sync.Provider>
  );
}

/**
 * Entrega ao shell o contexto validado pela página (`await requireSession()`): numa navegação no
 * cliente o layout não roda de novo, e sem isto o shell mostraria permissões e unidades antigas.
 */
export function SessionSync({ session }: { session: SessionContext }) {
  const sync = useContext(Sync);
  useEffect(() => {
    sync?.(session);
  }, [sync, session]);
  return null;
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
