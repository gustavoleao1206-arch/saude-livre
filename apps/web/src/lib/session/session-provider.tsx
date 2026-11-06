"use client";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import type { SessionContext, SessionUnit } from "@sl/contracts";
import { toast } from "sonner";
import { getMockProfile, getMockSession } from "@/mocks/session";
const Session = createContext<SessionContext | null>(null);
export function SessionProvider({ children }: { children: ReactNode }) {
  const params = useSearchParams();
  const profile = getMockProfile(params.get("profile"));
  const session = useMemo(() => getMockSession(profile), [profile]);
  return (
    <Session.Provider value={session}>
      <ActiveUnitProvider key={profile}>{children}</ActiveUnitProvider>
    </Session.Provider>
  );
}
export function useSession() {
  const session = useContext(Session);
  if (!session) throw new Error("Sessão não disponível. Use SessionProvider.");
  return session;
}
const ActiveUnit = createContext<{ activeUnit: SessionUnit; setActiveUnit: (id: string) => void } | null>(null);
export function ActiveUnitProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const [id, setId] = useState(session.activeUnitId);
  const activeUnit = session.units.find((unit) => unit.id === id) ?? session.units[0]!;
  function setActiveUnit(nextId: string) {
    const unit = session.units.find((item) => item.id === nextId);
    if (!unit || unit.id === id) return;
    setId(unit.id);
    toast.success(`Unidade alterada para ${unit.name}`);
  }
  return (
    <Session.Provider value={{ ...session, activeUnitId: activeUnit.id }}>
      <ActiveUnit.Provider value={{ activeUnit, setActiveUnit }}>{children}</ActiveUnit.Provider>
    </Session.Provider>
  );
}
export function useActiveUnit() {
  const unit = useContext(ActiveUnit);
  if (!unit) throw new Error("Unidade não disponível. Use ActiveUnitProvider.");
  return unit;
}
