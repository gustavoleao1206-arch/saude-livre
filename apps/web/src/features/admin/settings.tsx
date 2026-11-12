"use client";
import { useCallback } from "react";
import { useSession } from "@/lib/session/session-provider";
import { AdminPage, LoadState, useAdmin, useLoad } from "./components/shared";
import { SecurityForm } from "./settings/security";
import { ConsentTerms } from "./settings/terms";
export function SettingsPage() {
  const session = useSession();
  return (
    <AdminPage
      title="Configurações de segurança"
      description="Segurança, limites de uso e termos de consentimento para toda a rede."
      permission="admin.settings.manage"
    >
      <SettingsContent key={`${session.tenant.id}:${session.user.id}:${session.activeUnitId}`} />
    </AdminPage>
  );
}
function SettingsContent() {
  const api = useAdmin();
  const result = useLoad(useCallback(() => api.getSecuritySettings(), [api]));
  return (
    <div className="space-y-6">
      <LoadState loading={result.loading} error={result.error} retry={result.refresh} />
      {!result.loading && !result.error && result.data && <SecurityForm defaults={result.data} />}
      <ConsentTerms />
    </div>
  );
}
