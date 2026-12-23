"use client";
import { CameraIcon, FileUpIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { BOLETO_INPUT_ACCEPT } from "../boletos-data";
import { newRow } from "./use-draft";
import { boletos } from "./text";

/** Um ou mais arquivos: escolher, soltar ou fotografar. */
export function BoletoFiles({
  busy,
  compact,
  onFiles,
}: {
  busy: boolean;
  compact?: boolean;
  onFiles: (files: File[]) => void;
}) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const help = useId();
  const pick = (el: HTMLInputElement) => {
    const chosen = [...(el.files ?? [])];
    el.value = "";
    if (chosen.length > 0) onFiles(chosen);
  };
  return (
    <div
      data-over={over || undefined}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const dropped = [...e.dataTransfer.files];
        if (dropped.length > 0 && !busy) onFiles(dropped);
      }}
      className={`flex min-w-0 flex-col items-center gap-3 rounded-xl border-2 border-dashed text-center transition-colors data-over:border-primary data-over:bg-primary/5 motion-reduce:transition-none ${compact ? "p-4" : "p-6 sm:p-10"}`}
    >
      {!compact && (
        <span className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
          <FileUpIcon aria-hidden="true" className="size-6" />
        </span>
      )}
      <div className="space-y-1">
        <p className={compact ? "text-sm font-medium" : "text-base font-semibold"}>Solte aqui os boletos</p>
        <p id={help} className="text-sm text-muted-foreground">
          PDF com uma ou várias páginas, fotos, ou vários arquivos de uma vez.
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button
          type="button"
          variant={compact ? "outline" : "default"}
          aria-describedby={help}
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          Escolher arquivos
        </Button>
        <Button
          type="button"
          variant="outline"
          className="pointer-fine:hidden"
          disabled={busy}
          onClick={() => camera.current?.click()}
        >
          <CameraIcon aria-hidden="true" />
          Tirar foto
        </Button>
      </div>
      <input
        ref={input}
        type="file"
        multiple
        className="hidden"
        accept={BOLETO_INPUT_ACCEPT}
        aria-label="Arquivos dos boletos"
        onChange={(e) => pick(e.target)}
      />
      <input
        ref={camera}
        type="file"
        className="hidden"
        accept="image/*"
        capture="environment"
        aria-label="Foto do boleto"
        onChange={(e) => pick(e.target)}
      />
    </div>
  );
}

/** O que está escrito no campo e o último aviso sobre ele. */
export interface CodeEntryState {
  readonly text: string;
  readonly message?: { readonly text: string; readonly wrong: boolean };
}
export const NO_ENTRY: CodeEntryState = { text: "" };

/** Uma linha digitável por linha do campo; entram só as que conferem. */
export function CodeEntry({
  id,
  entry: { text, message },
  onEntry,
  today,
  busy,
  onAdd,
}: {
  id: string;
  entry: CodeEntryState;
  onEntry: (next: CodeEntryState) => void;
  today: string;
  busy: boolean;
  /** Os boletos que conferem, e se sobrou alguma linha para corrigir. */
  onAdd: (rows: C.BoletoDraftRowValues[], wrong: boolean) => void;
}) {
  return (
    <form
      method="post"
      noValidate
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        const lines = text
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (lines.length === 0) {
          onEntry({ text, message: { text: "Digite ou cole a linha digitável do boleto.", wrong: true } });
          return;
        }
        const good = lines.filter((l) => C.parsePaymentCode(l, today).ok);
        const bad = lines.filter((l) => !good.includes(l));
        onEntry({
          text: bad.join("\n"),
          message:
            bad.length > 0
              ? {
                  text: `${good.length > 0 ? `${boletos(good.length)} na conferência. ` : ""}${bad.length === 1 ? "Esta linha não confere" : "Estas linhas não conferem"}: compare com o papel e corrija.`,
                  wrong: true,
                }
              : { text: `${boletos(good.length)} na conferência.`, wrong: false },
        });
        onAdd(
          good.map((code) => newRow({ code, source: "typed" })),
          bad.length > 0,
        );
      }}
    >
      <label htmlFor={id} className="block text-sm font-medium">
        Digitar ou colar a linha digitável
      </label>
      <textarea
        id={id}
        rows={2}
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        maxLength={4000}
        value={text}
        aria-invalid={message?.wrong || undefined}
        aria-describedby={`${id}-ajuda${message ? ` ${id}-aviso` : ""}`}
        onChange={(e) => onEntry({ text: e.target.value })}
        className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
      />
      <p id={`${id}-ajuda`} className="text-xs text-muted-foreground">
        Com vários boletos, cole um em cada linha.
      </p>
      {message && (
        <p
          id={`${id}-aviso`}
          role={message.wrong ? "alert" : "status"}
          className={`text-sm ${message.wrong ? "text-danger" : "text-success"}`}
        >
          {message.text}
        </p>
      )}
      <Button type="submit" variant="outline" disabled={busy}>
        Adicionar
      </Button>
    </form>
  );
}
