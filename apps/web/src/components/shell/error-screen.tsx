"use client";
// Tela de erro inesperado dos error boundaries (src/app/error.tsx, src/app/(app)/error.tsx e
// src/app/global-error.tsx). Em produção a mensagem de um erro de Server Component é removida (só
// sobra o `digest`), então o texto é sempre o do catálogo; o código ajuda a achar o erro no log.
// "Sair" encerra a sessão quando a API responde e leva ao login de qualquer forma.
import { useState } from "react";
import { CircleAlert, LogOut, RotateCcw } from "lucide-react";
import { problemCodeInfo } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { logout } from "@/features/auth/data";

function digestOf(error: unknown): string | null {
  const digest = error instanceof Error ? (error as Error & { digest?: unknown }).digest : undefined;
  return typeof digest === "string" && digest !== "" ? digest : null;
}

export function ErrorScreen({ error, retry }: { error: unknown; retry: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const digest = digestOf(error);
  async function signOut() {
    if (leaving) return;
    setLeaving(true);
    try {
      await logout();
    } catch {
      // API fora do ar ou sessão já encerrada: o login continua sendo o destino.
    }
    // Navegação completa de propósito: descarta a árvore que falhou (inclusive no global-error).
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- ver acima
    window.location.assign("/login");
  }
  return (
    <div role="alert" className="surface mx-auto flex max-w-lg flex-col items-center gap-4 p-6 text-center sm:p-8">
      <CircleAlert aria-hidden="true" className="size-8 text-danger" />
      <h1 className="text-xl font-semibold">Não foi possível carregar esta página</h1>
      <p className="text-sm text-muted-foreground">{problemCodeInfo("internal_error").message}</p>
      {digest && (
        <p className="text-xs text-muted-foreground">
          Código para o suporte: <code className="break-all">{digest}</code>
        </p>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        <Button onClick={retry} disabled={leaving}>
          <RotateCcw aria-hidden="true" />
          Tentar novamente
        </Button>
        <Button variant="outline" onClick={() => void signOut()} loading={leaving}>
          <LogOut aria-hidden="true" />
          Sair
        </Button>
      </div>
    </div>
  );
}
