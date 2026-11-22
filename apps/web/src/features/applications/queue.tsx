"use client";
import { useCallback, useRef, useState } from "react";
import type { DoseEntitlement, DoseEntitlementPage } from "@sl/contracts";
import { PageHeader } from "@/components/ds/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSession } from "@/lib/session/session-provider";
import { ApplicationFlow } from "./flow";
import { dateTime, ErrorNotice, LoadState, useApplications, useLoad } from "./shared";
export function ApplicationsPage() {
  const session = useSession();
  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title="Aplicações"
        description="Doses pendentes da unidade ativa. Confira a pessoa antes de iniciar."
        breadcrumb={[{ label: "Início", href: "/dashboard" }, { label: "Aplicações" }]}
      />
      {session.activeUnitId && session.permissions.includes("applications.write") ? (
        <Queue key={`${session.user.id}:${session.activeUnitId}:${session.permissions.join()}`} />
      ) : (
        <p className="surface p-6">Você não tem permissão para registrar aplicações nesta unidade.</p>
      )}
    </div>
  );
}
function Queue() {
  const { session, sales, timezone } = useApplications();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<DoseEntitlement>();
  const [revision, setRevision] = useState(0);
  const load = useCallback(
    (cursor?: string) => sales.entitlements({ unitId: session.activeUnitId!, status: "pending", cursor, limit: 30 }),
    [sales, session.activeUnitId],
  );
  return (
    <div className="space-y-4">
      <label className="block space-y-2 text-sm">
        <span>Buscar por nome na lista carregada</span>
        <Input value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
      </label>
      <QueueItems key={revision} query={query} load={load} timezone={timezone} onSelect={setSelected} />
      {selected && (
        <ApplicationFlow
          entitlement={selected}
          onClose={() => {
            setSelected(undefined);
            setRevision((v) => v + 1);
          }}
        />
      )}
    </div>
  );
}
function QueueItems({
  query,
  load,
  timezone,
  onSelect,
}: {
  query: string;
  load: (cursor?: string) => Promise<DoseEntitlementPage>;
  timezone: string;
  onSelect: (item: DoseEntitlement) => void;
}) {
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
    <>
      <LoadState loading={result.loading} error={result.error} retry={result.refresh} />
      {!result.loading && !result.error && (
        <>
          <p role="status" className="text-sm text-muted-foreground">
            {shown.length} dose(s) encontrada(s) em {items.length} carregada(s).
          </p>
          {!shown.length && (
            <p className="surface p-6">
              {query ? "Nenhuma pessoa encontrada na lista carregada." : "Nenhuma dose pendente nesta unidade."}
            </p>
          )}
          <ul className="space-y-3">
            {shown.map((item) => (
              <li key={item.id} className="surface flex min-w-0 flex-wrap items-center justify-between gap-4 p-4">
                <div className="min-w-0 space-y-1">
                  <h2 className="break-words font-semibold">
                    {item.beneficiary?.name ?? "Beneficiário não informado"}
                  </h2>
                  <p className="break-words text-sm">{item.vaccineName}</p>
                  <p className="text-sm text-muted-foreground">
                    Venda nº {item.saleNumber} · {dateTime(item.createdAt, timezone)}
                  </p>
                  {!item.beneficiary && <p className="text-sm">Vincule a pessoa na venda antes de aplicar.</p>}
                </div>
                <Button
                  disabled={!item.beneficiary}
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
    </>
  );
}
