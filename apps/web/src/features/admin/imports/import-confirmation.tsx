import { useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { importErrorMessage } from "./import-error";

// Mesmo padrão de foco e bloqueio durante o envio do diálogo de exclusão da T-0034.
// O diálogo fica montado após falha para preservar a tentativa e sua chave.
export function ImportConfirmation({
  action,
  allowed,
  description,
  onConfirm,
  onClose,
  returnTo,
}: {
  action: "confirm" | "cancel";
  allowed: boolean;
  description: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
  returnTo: RefObject<HTMLElement | null>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending.current) onClose();
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto motion-reduce:animate-none"
        showCloseButton={!busy}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnTo.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{action === "confirm" ? "Cadastrar pela planilha?" : "Cancelar importação?"}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Voltar
          </Button>
          <Button
            variant={action === "cancel" ? "destructive" : "default"}
            disabled={busy || !allowed}
            aria-busy={busy}
            onClick={async () => {
              if (sending.current || !allowed) return;
              sending.current = true;
              setBusy(true);
              setError(null);
              try {
                await onConfirm();
                onClose();
              } catch (cause) {
                setError(importErrorMessage(cause));
              } finally {
                sending.current = false;
                setBusy(false);
              }
            }}
          >
            {busy ? "Aguarde…" : action === "confirm" ? "Confirmar cadastro" : "Confirmar cancelamento"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
