"use client";
import Link from "next/link";
import { useState } from "react";
import * as C from "@sl/contracts";
import { PageHeader } from "@/components/ds/page-header";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { notificationScope, useNotificationFeed } from "./feed";
import { NotificationError, NotificationItems } from "./items";

export function NotificationsPage() {
  const session = useSession();
  return <NotificationsList key={notificationScope(session)} />;
}
function NotificationsList() {
  const session = useSession();
  const { data, loading, error, retry } = useNotificationFeed();
  const [source, setSource] = useState("");
  const [unseen, setUnseen] = useState(false);
  const items = data?.items.filter((item) => (!source || item.source === source) && (!unseen || !item.seen)) ?? [];
  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title="Avisos"
        description="Acompanhe os avisos da unidade ativa, reunidos em um só lugar."
        actions={
          session.networkPermissions.includes("admin.settings.manage") ? (
            <Button asChild variant="outline">
              <Link href="/configuracoes/avisos">Configurar rotinas</Link>
            </Button>
          ) : undefined
        }
      />
      <div className="flex flex-wrap items-end gap-4 rounded-lg border bg-card p-4">
        <label className="flex min-w-0 flex-col gap-2 text-sm font-medium">
          Módulo
          <select
            value={source}
            onChange={(event) => setSource(event.target.value)}
            className="h-10 max-w-full rounded-md border border-input bg-background px-3 text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <option value="">Todos os módulos</option>
            {C.NOTIFICATION_SOURCES.map((key) => (
              <option key={key} value={key}>
                {C.NOTIFICATION_SOURCE_LABELS[key]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-h-10 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={unseen}
            onChange={(event) => setUnseen(event.target.checked)}
            className="size-4 accent-primary"
          />
          Só não vistos
        </label>
      </div>
      {loading && <p role="status">Carregando avisos…</p>}
      {error && <NotificationError message={error} retry={retry} />}
      {data && (
        <>
          <p role="status" className="text-sm text-muted-foreground">
            {items.length} {items.length === 1 ? "aviso" : "avisos"}
          </p>
          {data.items.length > 0 && !items.length ? (
            <p className="py-8 text-center text-sm">Nenhum aviso corresponde aos filtros.</p>
          ) : (
            <NotificationItems items={items} />
          )}
        </>
      )}
    </div>
  );
}
