"use client";
import { CircleAlert, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

// Variante do estado de erro para o fluxo de pendentes, com o texto de recuperação desta tela.
function ErrorState({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="surface flex min-h-64 flex-col items-center justify-center gap-3 p-6 text-center">
      <CircleAlert aria-hidden="true" className="size-8 text-danger" />
      <h2 className="font-semibold">Não foi possível carregar os dados</h2>
      <p className="text-sm text-muted-foreground">Tente de novo para atualizar esta seleção.</p>
      <Button variant="outline" onClick={onRetry}>
        <RotateCcw aria-hidden="true" />
        Tentar de novo
      </Button>
    </div>
  );
}
export function PendingLoadState({ state }: { state: { loading: boolean; error?: unknown; reload: () => void } }) {
  if (state.error) return <ErrorState onRetry={state.reload} />;
  if (!state.loading) return null;
  return (
    <div role="status" aria-label="Carregando dados" className="space-y-3">
      <Skeleton className="h-8 w-2/3 motion-reduce:animate-none" />
      <Skeleton className="h-24 w-full motion-reduce:animate-none" />
    </div>
  );
}
