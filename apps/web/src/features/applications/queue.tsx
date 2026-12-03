"use client";
import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { StatusBadge } from "@/components/ds/status-badge";
import { problemCodeInfo, type DoseEntitlement, type DoseEntitlementPage } from "@sl/contracts";
import { PageHeader } from "@/components/ds/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSession } from "@/lib/session/session-provider";
import { ApplicationFlow } from "./flow";
import { dateTime, ErrorNotice, LoadState, useApplications, useLoad } from "./shared";
const groups = [
  { status: "reserved", title: "Reservadas", badge: "Reservado" },
  { status: "scheduled", title: "Agendadas", badge: "Agendado" },
  { status: "pending", title: "Pendentes", badge: "Pendente" },
] as const;
type QueueGroup = (typeof groups)[number];
const openStatuses = new Set<DoseEntitlement["status"]>(groups.map((group) => group.status));
export function ApplicationsPage({ entitlementId }: { entitlementId?: string }) {
  const session = useSession();
  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title="Aplicações"
        description="Doses em aberto da unidade ativa. Confira a pessoa antes de iniciar."
        breadcrumb={[{ label: "Início", href: "/dashboard" }, { label: "Aplicações" }]}
      />
      {session.activeUnitId && session.permissions.includes("applications.write") ? (
        <Queue
          key={`${session.user.id}:${session.activeUnitId}:${session.permissions.join()}:${entitlementId ?? ""}`}
          entitlementId={z.uuid().safeParse(entitlementId).success ? entitlementId : undefined}
        />
      ) : (
        <p className="surface p-6">Você não tem permissão para registrar aplicações nesta unidade.</p>
      )}
    </div>
  );
}
function Queue({ entitlementId }: { entitlementId?: string }) {
  const router = useRouter();
  const { session, sales, timezone } = useApplications();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<DoseEntitlement>();
  const [revision, setRevision] = useState(0);
  const [linkDismissed, setLinkDismissed] = useState(false);
  // A dose do link (agenda, extrato do pacote): uma chamada só, pela dose. A API devolve a dose se ela vale nesta
  // unidade, inclusive a vendida em outra unidade (M09 Q1 e M10-2), sem a pessoa na URL (contratos 0.37.0).
  const linked = useLoad(
    useCallback(async () => {
      if (!entitlementId) return null;
      const page = await sales.entitlements({ unitId: session.activeUnitId!, entitlementId, limit: 1 });
      return page.items.find((item) => item.id === entitlementId && openStatuses.has(item.status)) ?? null;
    }, [entitlementId, sales, session.activeUnitId]),
  );
  const active = selected ?? (!linkDismissed && !linked.loading ? linked.data : undefined);
  return (
    <div className="space-y-4">
      {entitlementId && !linkDismissed && (
        <>
          <LoadState loading={linked.loading} error={linked.error} retry={linked.refresh} />
          {!linked.loading && !linked.error && !linked.data && (
            <p role="status" className="surface p-4">
              Esta dose não está mais em aberto nesta unidade.
            </p>
          )}
        </>
      )}
      <label className="block space-y-2 text-sm">
        <span>Buscar por nome na lista carregada</span>
        <Input value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
      </label>
      {groups.map((group) => (
        <QueueItems
          key={`${revision}:${group.status}`}
          group={group}
          query={query}
          sales={sales}
          unitId={session.activeUnitId!}
          timezone={timezone}
          onSelect={setSelected}
        />
      ))}
      {active && (
        <ApplicationFlow
          entitlement={active}
          onClose={() => {
            setSelected(undefined);
            setLinkDismissed(true);
            router.replace("/aplicacoes");
            setRevision((v) => v + 1);
          }}
        />
      )}
    </div>
  );
}
function QueueItems({
  query,
  group,
  sales,
  unitId,
  timezone,
  onSelect,
}: {
  query: string;
  group: QueueGroup;
  sales: ReturnType<typeof useApplications>["sales"];
  unitId: string;
  timezone: string;
  onSelect: (item: DoseEntitlement) => void;
}) {
  const load = useCallback(
    (cursor?: string): Promise<DoseEntitlementPage> =>
      sales.entitlements({ unitId, status: group.status, cursor, limit: 30 }),
    [sales, unitId, group.status],
  );
  const result = useLoad(useCallback(() => load(), [load]));
  const [extra, setExtra] = useState<{ items: DoseEntitlement[]; nextCursor: string | null }>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const latch = useRef(false);
  const items = [...(result.data?.items ?? []), ...(extra?.items ?? [])];
  const shown = items.filter((item) =>
    (item.beneficiary?.name ?? "").toLocaleLowerCase("pt-BR").includes(query.trim().toLocaleLowerCase("pt-BR")),
  );
  const cursor = extra ? extra.nextCursor : result.data?.nextCursor;
  return (
    <section aria-labelledby={`queue-${group.status}`} className="space-y-3">
      <h2 id={`queue-${group.status}`} className="text-lg font-semibold">
        {group.title}
      </h2>
      <LoadState loading={result.loading} error={result.error} retry={result.refresh} />
      {!result.loading && !result.error && (
        <>
          <p role="status" className="text-sm text-muted-foreground">
            {shown.length} dose(s) encontrada(s) em {items.length} carregada(s).
          </p>
          {!shown.length && (
            <p className="surface p-6">
              {query ? "Nenhuma pessoa encontrada na lista carregada." : `Nenhuma dose neste grupo na unidade ativa.`}
            </p>
          )}
          <ul className="space-y-3">
            {shown.map((item) => (
              <li key={item.id} className="surface flex min-w-0 flex-wrap items-center justify-between gap-4 p-4">
                <div className="min-w-0 space-y-1">
                  <h3 className="break-words font-semibold">
                    {item.beneficiary?.name ?? "Beneficiário não informado"}
                  </h3>
                  <StatusBadge status={group.badge} />
                  {item.package && (
                    <p className="rounded border px-2 py-1 text-sm font-medium">
                      Coberto pelo pacote · {item.package.packageName}
                    </p>
                  )}
                  {item.package?.expired && <p role="status">{problemCodeInfo("package.expired").message}</p>}
                  <p className="break-words text-sm">{item.vaccineName}</p>
                  <p className="text-sm text-muted-foreground">
                    Venda nº {item.saleNumber} · {dateTime(item.createdAt, timezone)}
                  </p>
                  {!item.beneficiary && <p className="text-sm">Vincule a pessoa na venda antes de aplicar.</p>}
                </div>
                <Button
                  disabled={!item.beneficiary || item.package?.expired}
                  onClick={() => onSelect(item)}
                  aria-label={`Aplicar ${item.vaccineName} em ${item.beneficiary?.name ?? "pessoa não informada"}`}
                >
                  Aplicar
                </Button>
              </li>
            ))}
          </ul>
          <ErrorNotice error={error} />
          {cursor && (
            <Button
              variant="outline"
              loading={busy}
              onClick={async () => {
                if (latch.current) return;
                latch.current = true;
                setBusy(true);
                setError(undefined);
                try {
                  const page = await load(cursor);
                  setExtra((previous) => ({
                    items: [...(previous?.items ?? []), ...page.items],
                    nextCursor: page.nextCursor,
                  }));
                } catch (e) {
                  setError(e);
                } finally {
                  latch.current = false;
                  setBusy(false);
                }
              }}
            >
              Carregar mais doses
            </Button>
          )}
        </>
      )}
    </section>
  );
}
