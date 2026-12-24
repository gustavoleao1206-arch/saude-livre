"use client";
import { useEffect, useEffectEvent } from "react";
import { RefreshCw, WifiOff } from "lucide-react";
import { AGENDA_REFRESH_SECONDS } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { hour } from "../center/shared";

/** A Central se atualiza sozinha: no intervalo (o da agenda, na sala), ao voltar para a aba e quando a conexão volta. */
export function useLive(refresh: () => void, seconds: number = AGENDA_REFRESH_SECONDS) {
  const run = useEffectEvent(refresh);
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== "hidden") run();
    };
    const timer = setInterval(tick, seconds * 1000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("online", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("online", tick);
    };
  }, [seconds]);
}

/** A hora da última resposta válida, e o aviso quando a atualização parou de chegar. */
export function LiveStatus({
  asOf,
  timezone,
  failed,
  busy,
  onRetry,
}: {
  asOf: string | undefined;
  timezone: string;
  /** Por que a atualização não chegou. */
  failed: string | null;
  busy: boolean;
  onRetry: () => void;
}) {
  if (!asOf) return null;
  if (failed)
    return (
      <div
        role="alert"
        className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning"
      >
        <span className="flex items-center gap-2">
          <WifiOff className="size-4 shrink-0" aria-hidden="true" />
          <span>
            {failed} O que está na tela é das {hour(asOf, timezone)} e pode ter mudado. Confira antes de atender.
          </span>
        </span>
        <Button size="sm" variant="outline" className="h-9 bg-card text-foreground" loading={busy} onClick={onRetry}>
          Tentar agora
        </Button>
      </div>
    );
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      Atualizado às {hour(asOf, timezone)}
      <button
        type="button"
        aria-label="Atualizar agora"
        onClick={onRetry}
        className="inline-flex size-6 items-center justify-center rounded-md outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <RefreshCw className="size-3.5" aria-hidden="true" />
      </button>
    </span>
  );
}
