"use client";
// Aviso mostrado quando a área logada levou ao login porque a sessão terminou (ver src/lib/api/session-redirect.ts):
// a sessão expirou (`/login?expirada=1`) ou a rede foi suspensa (`/login?suspensa=1`, contratos 0.37.0). A mensagem
// é a do catálogo de problemas: a URL só traz o código fixo, nunca o texto. Depois de exibido, o parâmetro sai da
// barra de endereço (History API, integrada ao roteador do Next): recarregar o login não repete o aviso.
import { useEffect } from "react";
import { problemCodeInfo } from "@sl/contracts";
import { LOGIN_PATH } from "@/lib/api/session-redirect";
export type SessionEndedReason = "auth.session_expired" | "auth.tenant_suspended";
export function SessionEndedNotice({ reason }: { reason: SessionEndedReason }) {
  useEffect(() => {
    if (window.location.pathname === LOGIN_PATH && window.location.search)
      window.history.replaceState(null, "", LOGIN_PATH);
  }, []);
  return (
    <p role="status" className="mb-6 rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm text-warning">
      {problemCodeInfo(reason).message}
    </p>
  );
}
