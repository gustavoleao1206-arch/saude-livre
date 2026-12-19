"use client";
import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import type * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { problemMessage } from "@/lib/api/problem";
import { useStock } from "./shared";

/** Escolhe o XML de uma NF-e e o guarda pela unidade ativa (ADR-0054). Recusas da API aparecem junto do botão. */
export function NfeXmlButton({
  label,
  help,
  onStored,
}: {
  label: string;
  help?: string;
  /** Devolve o que mostrar como erro quando o arquivo guardado não é o esperado. */
  onStored: (note: C.NfeDocumentStored, file: File) => string | void | Promise<string | void>;
}) {
  const { stock } = useStock();
  const input = useRef<HTMLInputElement>(null);
  const live = useRef(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function send(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || busy) return;
    setBusy(true);
    setError("");
    try {
      const note = await stock.storeNfe(file);
      if (!live.current) return;
      const refusal = await onStored(note, file);
      if (live.current) setError(refusal ?? "");
    } catch (cause) {
      if (live.current) setError(problemMessage(cause));
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <div className="min-w-0 space-y-2">
      <Button
        type="button"
        variant="outline"
        className="h-auto min-h-10 max-w-full whitespace-normal py-2"
        loading={busy}
        disabled={busy}
        aria-invalid={!!error}
        aria-describedby={[help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ") || undefined}
        onClick={() => input.current?.click()}
      >
        {busy ? "Guardando a nota…" : label}
      </Button>
      <input
        ref={input}
        type="file"
        className="hidden"
        hidden
        accept=".xml,text/xml,application/xml"
        aria-label={label}
        disabled={busy}
        onChange={(event) => void send(event)}
      />
      {help && (
        <p id={`${id}-help`} className="text-sm text-muted-foreground">
          {help}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
