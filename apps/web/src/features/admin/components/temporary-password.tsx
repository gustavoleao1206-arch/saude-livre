"use client";
import { useRef, useState } from "react";
import type { TemporaryPassword } from "@sl/contracts";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { dateTime } from "./shared";
export function TemporaryPasswordDialog({
  credentials,
  onClose,
  returnFocusId,
}: {
  credentials: TemporaryPassword;
  onClose: () => void;
  returnFocusId?: string;
}) {
  const [noted, setNoted] = useState(false);
  const [message, setMessage] = useState("");
  const returnFocus = useRef<HTMLElement | null>(
    typeof document !== "undefined" ? (document.activeElement as HTMLElement) : null,
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && noted) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        onEscapeKeyDown={(event) => {
          if (!noted) event.preventDefault();
        }}
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (returnFocusId) document.getElementById(returnFocusId)?.focus();
          else returnFocus.current?.focus();
        }}
      >
        <DialogTitle>Senha provisória</DialogTitle>
        <DialogDescription>
          Esta senha não será exibida novamente. Entregue-a pessoalmente ao usuário.
        </DialogDescription>
        <p className="break-all rounded-lg bg-muted p-4 font-mono text-2xl font-semibold select-all">
          {credentials.temporaryPassword}
        </p>
        <p>Válida até {dateTime(credentials.expiresAt)} (72 horas).</p>
        <Button
          variant="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(credentials.temporaryPassword);
              setMessage("Senha copiada.");
            } catch {
              setMessage("Não foi possível copiar. Selecione e copie a senha manualmente.");
            }
          }}
        >
          Copiar senha
        </Button>
        <p role="status">{message}</p>
        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            checked={noted}
            onChange={(event) => setNoted(event.target.checked)}
            className="size-5"
          />
          Anotei a senha
        </label>
        <Button disabled={!noted} onClick={onClose}>
          Concluir
        </Button>
      </DialogContent>
    </Dialog>
  );
}
