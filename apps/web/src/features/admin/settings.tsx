"use client";
import { useCallback } from "react";
import { SecuritySettingsSchema } from "@sl/contracts";
import { AdminPage, ContractForm, LoadState, useAdmin, useLoad } from "./components/shared";
export function SettingsPage() {
  return (
    <AdminPage
      title="Configurações de segurança"
      description="Defina os prazos de sessão e de confirmação do autenticador para toda a rede."
      permission="admin.settings.manage"
    >
      <SettingsContent />
    </AdminPage>
  );
}
function SettingsContent() {
  const api = useAdmin();
  const result = useLoad(useCallback(() => api.getSecuritySettings(), [api]));
  return (
    <>
      <LoadState loading={result.loading} error={result.error} retry={result.refresh} />
      {result.data && (
        <section className="surface max-w-2xl space-y-5 p-5">
          <h2 className="font-semibold">Sessões e MFA</h2>
          <p className="text-sm text-muted-foreground">
            A inatividade deve ser menor ou igual à duração máxima da sessão. O prazo de MFA considera o tempo sem uso
            do dispositivo confiável.
          </p>
          <ContractForm
            schema={SecuritySettingsSchema}
            defaults={result.data}
            fields={[
              {
                name: "sessionIdleMinutes",
                label: "Inatividade da sessão (min)",
                type: "number",
                help: "De 5 a 240 minutos.",
              },
              {
                name: "sessionMaxHours",
                label: "Duração máxima da sessão (h)",
                type: "number",
                help: "De 1 a 24 horas.",
              },
              {
                name: "mfaReauthIdleHours",
                label: "Pedir o MFA de novo após X horas sem uso",
                type: "number",
                help: "De 1 a 24 horas. Padrão: 4 horas.",
              },
            ]}
            submit={api.updateSecuritySettings}
          />
        </section>
      )}
    </>
  );
}
