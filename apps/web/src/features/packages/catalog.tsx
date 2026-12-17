"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { usePackageWorkspace } from "./rollout";
import { CommercialActions } from "./catalog-offer";
import { CatalogWorkspace } from "./catalog-workspace";
import { CommercialSummary } from "./pricing";
import { useCallback, useEffect, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  useCommerce,
  useCursor,
  useLoad,
  useDebounced,
  ListState,
  LoadState,
  Filter,
  Section,
  Modal,
  Stamp,
  Result,
  Field,
} from "@/features/sales/shared";
import { SupplyForm } from "@/features/sales/form-errors";
import {
  PackagesPage,
  usePackages,
  Composition,
  ageRange,
  canReadPackageDemand,
  canReadPackageReports,
} from "./shared";
import { PackageEditor } from "./editor";
export function PackageListPage() {
  const { session } = useCommerce();
  const enabled = usePackageWorkspace();
  const router = useRouter();
  const destination = session.permissions.includes("packages.read")
    ? null
    : canReadPackageReports(session.permissions)
      ? "/pacotes/relatorios"
      : canReadPackageDemand(session.permissions)
        ? "/pacotes/demanda"
        : null;
  useEffect(() => {
    if (destination) router.replace(destination);
  }, [destination, router]);
  if (enabled && session.permissions.includes("packages.read")) {
    const key = [
      session.tenant.id,
      session.user.id,
      session.activeUnitId,
      session.permissions.join(),
      session.networkPermissions.join(),
    ].join(":");
    return <CatalogWorkspace key={key} detail={(id, refresh) => <PackageDetail id={id} onChanged={refresh} />} />;
  }
  return (
    <PackagesPage
      title="Pacotes"
      reports={destination === "/pacotes/relatorios"}
      demand={destination === "/pacotes/demanda"}
    >
      {destination ? (
        <p role="status">Abrindo {destination === "/pacotes/relatorios" ? "Relatórios" : "Demanda para compras"}…</p>
      ) : (
        <PackageList />
      )}
    </PackagesPage>
  );
}
function PackageList() {
  const api = usePackages();
  const { network } = useCommerce();
  const [q, setQ] = useState(""),
    [status, setStatus] = useState("active");
  const search = useDebounced(q);
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        api.list({
          q: search || undefined,
          status: status === "active" || status === "inactive" ? status : undefined,
          cursor,
        }),
      [api, search, status],
    ),
  );
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Filter label="Buscar por nome" value={q} onChange={setQ} />
        <Filter
          label="Situação"
          value={status}
          onChange={setStatus}
          options={{ active: "Ativos", inactive: "Inativos", "": "Todos" }}
        />
      </div>
      {network("packages.manage") && (
        <Button asChild>
          <Link href="/pacotes/novo">Novo pacote</Link>
        </Button>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        {list.items.map((p) => (
          <article key={p.id} className="min-w-0 space-y-3 rounded-xl border bg-card p-5">
            <h2 className="font-semibold">
              <Link className="underline" href={`/pacotes/${p.id}`}>
                {p.name}
              </Link>
            </h2>
            <p>
              {ageRange(p)} · {p.status === "active" ? "Ativo" : "Inativo"}
            </p>
            <Composition version={p.current} />
          </article>
        ))}
      </div>
      <ListState list={list} />
    </>
  );
}
export function PackageDetailPage({ id }: { id: string }) {
  return (
    <PackagesPage title="Detalhes do pacote">
      <PackageDetail id={id} />
    </PackagesPage>
  );
}
function PackageDetail({ id, onChanged }: { id: string; onChanged?: () => void }) {
  const workspace = usePackageWorkspace();
  const api = usePackages();
  const { unitId, network } = useCommerce();
  const router = useRouter();
  const state = useLoad(useCallback(() => api.get(id), [api, id]));
  const [action, setAction] = useState<"edit" | "composition" | "status" | "duplicate" | null>(null),
    [result, setResult] = useState("");
  const p = state.data;
  const done = () => {
    setAction(null);
    state.reload();
    setResult("Pacote atualizado.");
    onChanged?.();
  };
  return (
    <>
      <LoadState state={state} />
      <Result>{result}</Result>
      {p && (
        <>
          {workspace && !state.loading && !state.error && <CommercialActions model={p} />}
          <Section title={p.name}>
            {p.description && <p>{p.description}</p>}
            {workspace && (
              <p className="text-xs text-muted-foreground">
                Código <span className="select-all font-mono">{p.id}</span>
              </p>
            )}
            <p>
              {ageRange(p)} · {p.status === "active" ? "Ativo" : "Inativo"}
            </p>
            <Composition version={p.current} model={workspace} />
            {network("packages.manage") && (
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setAction("edit")}>Editar dados</Button>
                <Button variant="outline" onClick={() => setAction("composition")}>
                  Nova versão (composição e condições)
                </Button>
                {workspace && (
                  <Button variant="outline" asChild>
                    <Link href={`/pacotes/novo?duplicar=${p.id}`} prefetch={false}>
                      Duplicar como rascunho
                    </Link>
                  </Button>
                )}
                <Button variant="outline" onClick={() => setAction("duplicate")}>
                  {workspace ? "Duplicar agora" : "Duplicar"}
                </Button>
                <Button variant="outline" onClick={() => setAction("status")}>
                  {p.status === "active" ? "Desativar" : "Reativar"}
                </Button>
              </div>
            )}
          </Section>
          <CommercialSummary key={p.version} id={id} unitId={unitId} />
          <Section title="Histórico de versões">
            <p>Cada venda mantém a versão contratada. Alterações afetam as próximas vendas.</p>
            {p.versions.map((v) => (
              <article className="space-y-3 rounded-lg border p-4" key={v.id}>
                <h3 className="font-semibold">Versão {v.number}</h3>
                <Composition version={v} model={workspace} />
                <p>
                  Criada por <Stamp value={v.created} />
                </p>
              </article>
            ))}
          </Section>
          {action && (
            <Modal
              title={
                action === "duplicate"
                  ? "Duplicar pacote"
                  : action === "edit"
                    ? "Editar dados"
                    : action === "composition"
                      ? "Nova versão (composição e condições)"
                      : p.status === "active"
                        ? "Desativar pacote"
                        : "Reativar pacote"
              }
              onClose={() => setAction(null)}
            >
              {action === "duplicate" ? (
                <SupplyForm
                  schema={C.VaccinePackageDuplicateRequestSchema}
                  defaults={{ name: "" }}
                  label="Duplicar pacote"
                  onSave={async (v) => {
                    const created = await api.duplicate(id, v);
                    router.push(`/pacotes/${created.id}`);
                  }}
                >
                  <Field name="name" label="Nome do novo pacote" />
                </SupplyForm>
              ) : action === "status" ? (
                <SupplyForm
                  schema={C.VaccinePackageStatusRequestSchema}
                  defaults={{ version: p.version }}
                  onReload={() => {
                    setAction(null);
                    state.reload();
                  }}
                  label="Confirmar situação"
                  onSave={async (v) => {
                    await api[p.status === "active" ? "deactivate" : "reactivate"](id, v);
                    done();
                  }}
                >
                  <p>{p.name}. As vendas existentes mantêm as doses e a composição gravadas.</p>
                </SupplyForm>
              ) : (
                <PackageEditor
                  initial={p}
                  compositionOnly={action === "composition"}
                  onDone={done}
                  onReload={() => {
                    setAction(null);
                    state.reload();
                  }}
                />
              )}
            </Modal>
          )}
        </>
      )}
    </>
  );
}
