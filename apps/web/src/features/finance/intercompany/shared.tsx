"use client";
import { useMemo } from "react";
import * as C from "@sl/contracts";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ds/empty-state";
import { SupplyError } from "@/features/purchases/shared";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { createIntercompanyData } from "@/features/finance/intercompany-data";
import { unitToday } from "@/features/finance/shared";

export function useIntercompany() {
  const session = useSession();
  const data = useMemo(() => createIntercompanyData(session), [session]);
  const timezone = session.units.find((unit) => unit.id === session.activeUnitId)?.timezone ?? "America/Maceio";
  return { data, session, timezone, today: unitToday(timezone) };
}
export function previousMonth(today: string) {
  const [year, month] = today.split("-").map(Number) as [number, number];
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}
export const monthLabel = (value: string) => `${value.slice(5, 7)}/${value.slice(0, 4)}`;
export const linkClass =
  "inline-flex min-h-11 items-center rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring";
export function Entity({ value }: { value: C.IntercompanyEntity | C.IntercompanyParty }) {
  return (
    <div className="space-y-1">
      <p className="font-medium">{value.name}</p>
      <p>{C.formatCnpj(value.cnpj)}</p>
      {"unit" in value && <p className="text-muted-foreground">{value.unit.name}</p>}
    </div>
  );
}
export function LoadingRows() {
  return (
    <div role="status" aria-label="Carregando dados" className="space-y-3">
      <span className="sr-only">Carregando dados…</span>
      {[1, 2, 3].map((row) => (
        <Skeleton key={row} className="h-16 w-full motion-reduce:animate-none" />
      ))}
    </div>
  );
}
export function CursorState({
  list,
  empty,
}: {
  list: { busy: boolean; error?: unknown; items: unknown[]; next: string | null; more: () => void; reload: () => void };
  empty: string;
}) {
  return (
    <>
      <SupplyError error={list.error} reload={list.reload} />
      {list.busy && <LoadingRows />}
      {!list.busy && !list.error && !list.items.length && (
        <EmptyState title={empty} description="Os movimentos entre CNPJs da rede aparecerão aqui." />
      )}
      {list.next && (
        <Button variant="outline" loading={list.busy} onClick={list.more}>
          Carregar mais
        </Button>
      )}
    </>
  );
}
