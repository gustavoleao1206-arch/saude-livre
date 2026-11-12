"use client";
// Aviso mostrado quando a área logada levou ao login por sessão expirada (`/login?expirada=1`,
// ver src/lib/api/session-redirect.ts). Depois de exibido, o parâmetro sai da barra de endereço
// (History API, integrada ao roteador do Next): recarregar o login não repete o aviso.
import { useEffect } from "react";
import { problemCodeInfo } from "@sl/contracts";
import { LOGIN_PATH } from "@/lib/api/session-redirect";
export function SessionExpiredNotice() {
  useEffect(() => {
    if (window.location.pathname === LOGIN_PATH && window.location.search)
      window.history.replaceState(null, "", LOGIN_PATH);
  }, []);
  return (
    <p role="status" className="mb-6 rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm text-warning">
      {problemCodeInfo("auth.session_expired").message}
    </p>
  );
}
