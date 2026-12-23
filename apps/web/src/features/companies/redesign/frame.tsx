"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, type ReactNode } from "react";
import { ArrowLeft, FileUp } from "lucide-react";
import type { PermissionCode } from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
import { Loading, Metrics, type Metric } from "@/features/finance/workspace/ui";
import { useCommerce, useLoad } from "@/features/sales/shared";
import { useHydrated } from "@/hooks/use-hydrated";
import { cn } from "cn";
import { useListHref } from "./place";
import { useCompaniesView } from "./rollout";

/** A tela nova onde ela está ligada; na outra unidade, ou para quem voltou à anterior, a tela de sempre. */
export function CompaniesSwitch({ next, classic }: { next: ReactNode; classic: ReactNode }) {
  const view = useCompaniesView();
  if (view.enabled) return next;
  return (
    <>
      {classic}
      {view.available && (
        <p className="mt-6 text-xs text-muted-foreground print:hidden">
          <button
            type="button"
            onClick={view.toggle}
            className="min-h-6 underline underline-offset-2 hover:text-foreground"
          >
            Usar a tela nova de Empresas
          </button>
        </p>
      )}
    </>
  );
}

const heading = "text-xl font-bold tracking-tight sm:text-[28px] sm:leading-9";

/** Quem não lê as empresas não vê a tela; a unidade ou o papel que mudam começam a tela do zero. */
export function CompaniesGate({
  title,
  permission = "companies.read",
  network: wide = false,
  children,
}: {
  title: string;
  permission?: PermissionCode;
  /** A permissão precisa valer na rede. */
  network?: boolean;
  children: ReactNode;
}) {
  const { session: s, can, network } = useCommerce();
  const hydrated = useHydrated();
  if (!(wide ? network(permission) : can(permission)))
    return (
      <div className="space-y-6">
        <h1 className={heading}>{title}</h1>
        <EmptyState
          title="Você não tem acesso a esta área"
          description={
            wide && can("companies.read")
              ? "Só quem cuida das empresas da rede importa contratos. Peça ao administrador."
              : "Seu papel não permite acessar esta área. Procure o administrador da rede."
          }
          action={
            wide && can("companies.read") ? (
              <Button asChild variant="outline">
                <Link href="/empresas">Voltar para Empresas</Link>
              </Button>
            ) : undefined
          }
        />
      </div>
    );
  // Os filtros vêm do endereço, que só o navegador conhece: até lá, o esqueleto da tela.
  if (!hydrated)
    return (
      <div className="space-y-4">
        <h1 className={heading}>{title}</h1>
        <Loading />
      </div>
    );
  return (
    <div
      key={[s.tenant.id, s.user.id, s.activeUnitId, s.permissions.join(), s.networkPermissions.join()].join(":")}
      className="@container min-w-0"
    >
      {children}
    </div>
  );
}

/** O link da importação, já com a empresa ou o contrato de onde a pessoa partiu. */
export const importHref = (from?: { companyId?: string; contractId?: string }) =>
  from?.contractId
    ? `/empresas/importar?contrato=${from.contractId}`
    : from?.companyId
      ? `/empresas/importar?empresa=${from.companyId}`
      : "/empresas/importar";
export function ImportButton({
  from,
  label = "Importar contrato em PDF",
  className,
  variant,
}: {
  from?: { companyId?: string; contractId?: string };
  label?: string;
  className?: string;
  variant?: "outline";
}) {
  return (
    <Button asChild variant={variant} className={className}>
      <Link href={importHref(from)}>
        <FileUp aria-hidden="true" />
        {label}
      </Link>
    </Button>
  );
}

const TABS = [
  ["companies", "/empresas", "Empresas"],
  ["contracts", "/empresas/contratos", "Contratos"],
] as const;
function Tabs({ current }: { current: "companies" | "contracts" }) {
  const hrefs = { companies: useListHref("/empresas"), contracts: useListHref("/empresas/contratos") };
  return (
    <nav aria-label="Empresas e contratos" className="flex gap-1 border-b">
      {TABS.map(([key, , label]) => (
        <Link
          key={key}
          href={hrefs[key]}
          aria-current={current === key ? "page" : undefined}
          className={cn(
            "relative -mb-px inline-flex h-11 items-center rounded-t-lg px-4 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
            current === key
              ? "border border-b-card bg-card font-semibold text-foreground before:absolute before:inset-x-0 before:-top-px before:h-1 before:rounded-t-lg before:bg-primary"
              : "font-medium text-muted-foreground hover:text-foreground",
          )}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

/** O cabeçalho das listas e das fichas: um título, uma ação principal e a volta. */
export function CompaniesFrame({
  title,
  description,
  back,
  tab,
  action,
  toggle = true,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  back?: { path: string; label: string };
  tab?: "companies" | "contracts";
  action?: ReactNode;
  /** O atalho para a tela anterior, só nas telas que têm as duas versões. */
  toggle?: boolean;
  children: ReactNode;
}) {
  const view = useCompaniesView();
  const href = useListHref(back?.path ?? "/empresas");
  return (
    <div className="min-w-0 space-y-4 sm:space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-72">
          {back && (
            <Link
              href={href}
              className="mb-1 inline-flex min-h-6 items-center gap-1.5 text-sm font-medium text-link hover:underline"
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
              {back.label}
            </Link>
          )}
          <h1 className={cn(heading, "break-words")}>{title}</h1>
          {description && <div className="mt-1 text-sm text-muted-foreground">{description}</div>}
        </div>
        {action && <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">{action}</div>}
      </header>
      {tab && <Tabs current={tab} />}
      {children}
      {toggle && (
        <p className="pt-2 text-xs text-muted-foreground print:hidden">
          <button
            type="button"
            onClick={view.toggle}
            className="min-h-6 underline underline-offset-2 hover:text-foreground"
          >
            Usar a tela anterior de Empresas
          </button>{" "}
          · os dados são os mesmos
        </p>
      )}
    </div>
  );
}

/** Os quatro números do topo, cada um com o filtro que o explica. */
export function useSummary(unitId: string | null) {
  const { companies } = useCommerce();
  return useLoad(useCallback(() => companies.summary(unitId ?? undefined), [companies, unitId]));
}
export function Summary({
  state,
  active,
  onFilter,
}: {
  state: ReturnType<typeof useSummary>;
  /** O indicador cujo filtro está em uso na lista aberta. */
  active: "active" | "in_force" | "expiring" | null;
  onFilter: (key: "active" | "in_force" | "expiring") => void;
}) {
  const router = useRouter();
  const { network } = useCommerce();
  const d = state.data;
  const value = (n: number | null | undefined) =>
    n === undefined || n === null ? <span className="text-muted-foreground">{state.error ? "—" : "…"}</span> : n;
  const items: Metric[] = [
    {
      key: "active",
      label: "Empresas ativas",
      value: value(d?.activeCompanies),
      tone: "info",
      active: active === "active",
      onSelect: () => onFilter("active"),
    },
    {
      key: "in_force",
      label: "Contratos vigentes",
      value: value(d?.contractsInForce),
      tone: "success",
      active: active === "in_force",
      onSelect: () => onFilter("in_force"),
    },
    {
      key: "expiring",
      label: "Vencem em até 30 dias",
      value: value(d?.contractsExpiring),
      tone: d?.contractsExpiring ? "warning" : "neutral",
      active: active === "expiring",
      onSelect: () => onFilter("expiring"),
    },
  ];
  if (network("companies.manage"))
    items.push({
      key: "imports",
      label: "Importações a revisar",
      value: value(d?.importsToReview),
      tone: d?.importsToReview ? "warning" : "neutral",
      onSelect: () => router.push("/empresas/importar"),
    });
  return <Metrics label="Resumo de empresas e contratos" items={items} />;
}
