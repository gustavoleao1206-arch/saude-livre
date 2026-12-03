"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { problemMessage } from "@/lib/api/problem";

/** A identidade da consulta impede que respostas antigas substituam os filtros mais recentes. */
export function useManagementResource<T>(load: () => Promise<T>) {
  const [attempt, retry] = useState(0);
  const [state, setState] = useState<{ load: typeof load; attempt: number; data?: T; lastData?: T; error?: unknown }>();
  useEffect(() => {
    let active = true;
    load().then(
      (data) => {
        if (active) setState({ load, attempt, data, lastData: data });
      },
      (error: unknown) => {
        if (active) setState((previous) => ({ load, attempt, error, lastData: previous?.lastData }));
      },
    );
    return () => {
      active = false;
    };
  }, [load, attempt]);
  const current = state?.load === load && state.attempt === attempt ? state : undefined;
  return {
    data: current?.data,
    previousData: state?.lastData,
    error: current?.error,
    loading: !current,
    retry: () => retry((n) => n + 1),
  };
}
export function ResourceStatus({ loading, error, retry }: { loading: boolean; error?: unknown; retry: () => void }) {
  if (loading)
    return (
      <div
        role="status"
        className="flex min-h-72 items-center justify-center rounded-xl bg-muted/40 text-sm text-muted-foreground"
      >
        Carregando painel gerencial…
      </div>
    );
  if (error)
    return (
      <div role="alert" className="flex min-h-72 flex-col items-center justify-center gap-4 rounded-xl border p-6">
        <p>{problemMessage(error)}</p>
        <Button variant="outline" onClick={retry}>
          Tentar de novo
        </Button>
      </div>
    );
  return null;
}
