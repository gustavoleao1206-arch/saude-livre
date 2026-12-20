"use client";
import { Undo2 } from "lucide-react";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { CatalogPage } from "./catalog";
import { CatalogWorkspace } from "./workspace/page";
import { useCatalogView } from "./workspace/rollout";

/** A porta de `/catalogo`: o catálogo novo nas unidades ligadas, o anterior nas outras e para quem preferir (ADR-0060). */
export function CatalogEntry() {
  const session = useSession();
  const { enabled, available, toggle } = useCatalogView();
  const { permissions } = session;
  if (enabled && (permissions.includes("stock.read") || permissions.includes("sales.read")))
    return <CatalogWorkspace />;
  if (!permissions.includes("stock.read"))
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold tracking-tight">Catálogo de vacinas e insumos</h1>
        <EmptyState
          title="Você não tem acesso a esta área"
          description="Seu papel não permite acessar esta área. Procure o administrador da rede."
        />
      </div>
    );
  return (
    <>
      {available && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-info-soft px-4 py-2 text-sm text-info">
          <p>Você está no catálogo anterior. Os cadastros são os mesmos nas duas telas.</p>
          <Button variant="outline" size="sm" onClick={toggle}>
            <Undo2 aria-hidden="true" />
            Usar o catálogo novo
          </Button>
        </div>
      )}
      <CatalogPage />
    </>
  );
}
