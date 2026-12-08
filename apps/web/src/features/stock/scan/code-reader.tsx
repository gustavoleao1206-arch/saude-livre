"use client";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { barcodePhotoReaderAvailable, detectProductCodes } from "../data";
import { dateLabel } from "../shared";

const subscribeAvailability = () => () => {};
export type CodeRead = { raw: string; reading: C.Gs1Reading };
export const readLotNumber = ({ raw, reading }: CodeRead) =>
  reading.lot ?? (reading.format === "unknown" ? raw.trim() : "");

export function CodeReader({ onRead }: { onRead: (value: CodeRead) => void }) {
  const id = useId();
  const [value, setValue] = useState("");
  const [last, setLast] = useState<CodeRead>();
  const available = useSyncExternalStore(subscribeAvailability, barcodePhotoReaderAvailable, () => false);
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  useEffect(() => {
    const invalidate = () => {
      generation.current++;
    };
    return invalidate;
  }, []);
  function read(raw: string) {
    if (!raw.trim()) return;
    generation.current++;
    const result = { raw, reading: C.parseGs1(raw) };
    setLast(result);
    setValue("");
    setChoices([]);
    setMessage("");
    setBusy(false);
    onRead(result);
  }
  return (
    <div className="min-w-0 space-y-3 rounded-lg border bg-muted/30 p-4">
      <label htmlFor={id} className="block text-sm font-medium">
        Código do frasco ou da caixa
      </label>
      <p id={`${id}-help`} className="text-sm text-muted-foreground">
        Aponte o leitor e aperte o gatilho
      </p>
      <div className="flex flex-wrap gap-2">
        <Input
          ref={input}
          id={id}
          value={value}
          autoComplete="off"
          maxLength={500}
          className="min-w-0 flex-1 basis-48"
          aria-describedby={`${id}-help`}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              read(event.currentTarget.value);
            }
            if (event.key === "GroupSeparator" || (event.ctrlKey && event.key === "]")) {
              event.preventDefault();
              const el = event.currentTarget;
              const start = el.selectionStart ?? value.length,
                end = el.selectionEnd ?? start;
              setValue(value.slice(0, start) + String.fromCharCode(29) + value.slice(end));
              requestAnimationFrame(() => el.setSelectionRange(start + 1, start + 1));
            }
          }}
        />
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            read(value);
            input.current?.focus();
          }}
        >
          Ler código
        </Button>
      </div>
      {available && (
        <>
          <Button
            type="button"
            variant="outline"
            className="min-h-12 w-full sm:w-auto"
            disabled={busy}
            onClick={() => file.current?.click()}
          >
            {busy ? "Lendo foto…" : "Fotografar o código"}
          </Button>
          <input
            ref={file}
            hidden
            type="file"
            accept="image/*"
            capture="environment"
            aria-label="Fotografar o código"
            onChange={async (event) => {
              const photo = event.target.files?.[0];
              event.target.value = "";
              if (!photo) return;
              const current = ++generation.current;
              setBusy(true);
              setChoices([]);
              setMessage("");
              const codes = await detectProductCodes(photo);
              if (current !== generation.current) return;
              setBusy(false);
              if (codes.length === 1) read(codes[0]!);
              else if (codes.length > 1) {
                setChoices(codes);
                setMessage("Encontramos mais de um código. Escolha qual ler.");
              } else setMessage("Não achamos código na foto. Aproxime, ilumine e tente de novo, ou digite o lote.");
            }}
          />
        </>
      )}
      <div aria-live="polite" aria-atomic="true" className="space-y-2 text-sm [overflow-wrap:anywhere]">
        {message && <p>{message}</p>}
        {last && (
          <>
            <p>
              Última leitura: GTIN {last.reading.gtin ?? "não informado"} · Lote{" "}
              {readLotNumber(last) || "não informado"} · Validade{" "}
              {last.reading.expiresOn ? dateLabel(last.reading.expiresOn) : "não informada"}
            </p>
            {last.reading.problems.map((p, i) => (
              <p key={i} className="text-warning">
                {p}
              </p>
            ))}
          </>
        )}
      </div>
      {choices.length > 0 && (
        <div className="grid gap-2" aria-label="Códigos encontrados">
          {choices.map((code, i) => {
            const reading = C.parseGs1(code);
            return (
              <Button
                key={i}
                type="button"
                variant="outline"
                className="h-auto whitespace-normal py-3"
                onClick={() => read(code)}
              >
                Código {i + 1}: GTIN {reading.gtin ?? "não informado"} · Lote{" "}
                {readLotNumber({ raw: code, reading }) || "não informado"} · Validade{" "}
                {reading.expiresOn ? dateLabel(reading.expiresOn) : "não informada"}
              </Button>
            );
          })}
        </div>
      )}
    </div>
  );
}
