"use client";
import type { ReactNode } from "react";
import type { PermissionCode } from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import { PageHeader } from "@/components/ds/page-header";
import { GROUPS } from "@/config/navigation";
import { useSession } from "@/lib/session/session-provider";

/**
 * Telas do Contábil (ADR-0052): são da rede, e nunca de uma unidade. Só valem as permissões dos papéis da rede toda, por
 * isso o gerente de unidade não entra aqui.
 */
export function AccountingPage({
  title,
  description,
  permission,
  children,
}: {
  title: string;
  description: string;
  permission: PermissionCode;
  children: ReactNode;
}) {
  const session = useSession();
  return (
    <div className="min-w-0 space-y-6 break-words">
      <PageHeader
        title={title}
        description={description}
        breadcrumb={[{ label: GROUPS.accounting }, { label: title }]}
      />
      {session.networkPermissions.includes(permission) ? (
        <div key={`${session.tenant.id}:${session.user.id}:${session.networkPermissions.join()}`} className="min-w-0">
          {children}
        </div>
      ) : (
        <EmptyState
          title="Você não tem acesso a esta área"
          description="O Contábil é da rede. Procure o administrador para revisar suas permissões."
        />
      )}
    </div>
  );
}
