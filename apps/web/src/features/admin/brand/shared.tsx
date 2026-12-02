"use client";
import { useMemo, type ReactNode } from "react";
import type { PermissionCode } from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { createSaasData } from "../saas-data";
import { AdminPage } from "../components/shared";
export function useSaas() {
  const session = useSession();
  return useMemo(() => createSaasData(session), [session]);
}
export function SaasPage({
  title,
  permission,
  children,
}: {
  title: string;
  permission: PermissionCode;
  children: ReactNode;
}) {
  const session = useSession();
  return (
    <AdminPage title={title} description="Área do Administrador da rede." permission={permission}>
      <div
        key={`${session.tenant.id}:${session.user.id}:${session.activeUnitId}`}
        className="[&_button]:h-auto [&_button]:min-h-10 [&_button]:max-w-full [&_button]:whitespace-normal"
      >
        {children}
      </div>
    </AdminPage>
  );
}
export const number = (value: number) => new Intl.NumberFormat("pt-BR").format(value);
