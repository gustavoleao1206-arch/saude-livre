"use client";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { problemMessage } from "@/lib/api/problem";

type Effect = "deactivate" | "reverse" | "cancel" | "delete";
type Reason =
  { kind: "text" } | { kind: "options"; label?: string; options: readonly { value: string; label: string }[] };
const descriptions: Record<Effect, string> = {
  deactivate: "Ele sai das listas e continua no histórico. Você pode reativá-lo depois.",
  reverse: "Será lançado um estorno com o motivo, e outra pessoa precisa aprovar.",
  cancel: "O registro será cancelado e continua no histórico.",
  delete: "Esta ação não pode ser desfeita.",
};
/** Monte ao abrir e desmonte ao fechar, para cada confirmação começar sem motivo ou erro anterior. */
export function DeleteDialog({
  effect,
  recordName,
  title,
  description,
  reason,
  onConfirm,
  onClose,
  errorMessage = problemMessage,
}: {
  effect: Effect;
  recordName: string;
  title?: string;
  description?: string;
  reason?: Reason;
  onConfirm: (reason: string) => Promise<unknown>;
  onClose: () => void;
  errorMessage?: (error: unknown) => string;
}) {
  const id = useId();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const returnTo = useRef<HTMLElement | null>(null);
  const valid =
    !reason ||
    (reason.kind === "text"
      ? value.trim().length >= 3 && value.trim().length <= 300
      : reason.options.some((o) => o.value === value));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending.current) onClose();
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg motion-reduce:animate-none"
        showCloseButton={!busy}
        onOpenAutoFocus={() => {
          returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = returnTo.current;
          const restored = target?.isConnected
            ? target
            : target?.getAttribute("aria-label")
              ? Array.from(document.querySelectorAll<HTMLButtonElement>("button[aria-label]")).find(
                  (button) => button.getAttribute("aria-label") === target.getAttribute("aria-label"),
                )
              : null;
          if (restored) restored.focus();
          else {
            const heading = document.querySelector<HTMLElement>("main h1, h1");
            if (heading) {
              heading.tabIndex = -1;
              heading.focus();
            }
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="pr-8 leading-snug">{title ?? `Excluir ${recordName}?`}</DialogTitle>
          <DialogDescription>{description ?? descriptions[effect]}</DialogDescription>
        </DialogHeader>
        <form
          method="post"
          className="space-y-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!valid || sending.current) return;
            sending.current = true;
            setBusy(true);
            setError(null);
            try {
              await onConfirm(value.trim());
              onClose();
            } catch (error) {
              setError(errorMessage(error));
            } finally {
              sending.current = false;
              setBusy(false);
            }
          }}
        >
          {reason?.kind === "text" && (
            <div className="space-y-2">
              <label htmlFor={id}>Motivo</label>
              <Textarea
                id={id}
                required
                minLength={3}
                maxLength={300}
                disabled={busy}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                aria-describedby={`${id}-count`}
              />
              <p id={`${id}-count`} className="text-sm">
                {value.length}/300 caracteres. Mínimo de 3 caracteres.
              </p>
            </div>
          )}
          {reason?.kind === "options" && (
            <div className="space-y-2">
              <p id={`${id}-label`}>{reason.label ?? "Motivo da anulação"}</p>
              <RadioGroup
                aria-labelledby={`${id}-label`}
                name={`${id}-reason`}
                required
                disabled={busy}
                value={value}
                onValueChange={setValue}
              >
                {reason.options.map((option, i) => (
                  <label key={option.value} htmlFor={`${id}-${i}`} className="flex min-h-11 items-center gap-3">
                    <RadioGroupItem id={`${id}-${i}`} value={option.value} />
                    {option.label}
                  </label>
                ))}
              </RadioGroup>
            </div>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              Voltar
            </Button>
            <Button type="submit" variant="destructive" disabled={!valid || busy} aria-busy={busy}>
              {busy ? "Excluindo…" : "Confirmar exclusão"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
