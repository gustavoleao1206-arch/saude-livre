"use client";
import { ErrorState } from "@/components/ds/error-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";

export function QualityLoadState({ state }: { state: { loading: boolean; error?: unknown; reload: () => void } }) {
  if (state.error) return <ErrorState onRetry={state.reload} />;
  if (!state.loading) return null;
  return (
    <div role="status" aria-label="Carregando dados" className="space-y-3">
      <Skeleton className="h-8 w-2/3 motion-reduce:animate-none" />
      <Skeleton className="h-24 w-full motion-reduce:animate-none" />
    </div>
  );
}
export function QualityListState({
  list,
}: {
  list: { busy: boolean; error?: unknown; reload: () => void; items: unknown[]; next: string | null; more: () => void };
}) {
  return (
    <>
      <QualityLoadState state={{ ...list, loading: list.busy }} />
      {!list.busy && !list.error && !list.items.length && <p>Nenhum registro encontrado.</p>}
      {list.next && (
        <Button variant="outline" disabled={list.busy} onClick={list.more}>
          Carregar mais
        </Button>
      )}
    </>
  );
}
