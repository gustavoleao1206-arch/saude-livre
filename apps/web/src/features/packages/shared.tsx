"use client";
import { useEffect, useMemo, type ReactNode } from "react";
import { GROUPS } from "@/config/navigation";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { PageHeader } from "@/components/ds/page-header";
import { EmptyState } from "@/components/ds/empty-state";
import { Boxes, Building2, ChartColumn, FileCheck2, PackageOpen, Plus, Search, ShoppingCart } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  canReadPackageReports,
  canReadPackageDemand,
  canReadSoldPackages,
  packageAreas,
  rememberPackageArea,
} from "./area-memory";
import { usePackageView } from "./rollout";
import { createPackagesData } from "./data";
export function usePackages() {
  const session = useSession();
  return useMemo(() => createPackagesData(session), [session]);
}
export { canReadPackageReports, canReadPackageDemand } from "./area-memory";
export function PackagesPage({
  title,
  manage = false,
  demand = false,
  reports = false,
  sold = false,
  action,
  banner,
  children,
}: {
  title: string;
  manage?: boolean;
  demand?: boolean;
  reports?: boolean;
  sold?: boolean;
  action?: ReactNode;
  banner?: ReactNode;
  children: ReactNode;
}) {
  const session = useSession();
  const pathname = usePathname();
  const canRead = session.permissions.includes("packages.read");
  const canReports = canReadPackageReports(session.permissions);
  const canDemand = canReadPackageDemand(session.permissions);
  const view = usePackageView();
  const canManage = session.networkPermissions.includes("packages.manage");
  const allowed = manage
    ? canManage
    : reports
      ? canReports
      : demand
        ? canDemand
        : sold
          ? canReadSoldPackages(session.permissions)
          : canRead;
  const areas = packageAreas(session.permissions);
  const links = areas.filter((a) => a.visible && (view.enabled || a.href !== "/pacotes/vendidos"));
  const key = [
    session.tenant.id,
    session.user.id,
    session.activeUnitId,
    session.permissions.join(),
    session.networkPermissions.join(),
  ].join(":");
  useEffect(() => {
    if (allowed) rememberPackageArea(session, pathname, view.enabled);
  }, [session, pathname, view.enabled, allowed]);
  if (view.enabled && allowed) {
    const unit = session.units.find((u) => u.id === session.activeUnitId);
    const icons = [Boxes, PackageOpen, FileCheck2, ChartColumn, ShoppingCart] as const;
    const selected =
      areas.find((a) => a.href === pathname)?.href ??
      (pathname.startsWith("/pacotes/extrato/") ? "/pacotes/vendidos" : "/pacotes");
    const mainTitle = pathname === "/pacotes" || title === "Pacotes" ? "Pacotes de vacinação" : title;
    const patientSearch = (
      <Button onClick={() => document.getElementById("package-patient-search")?.focus()}>
        <Search aria-hidden="true" /> Localizar paciente
      </Button>
    );
    const fallbackAction = sold ? (
      patientSearch
    ) : pathname !== "/pacotes" ? null : canManage ? (
      <Button asChild>
        <Link prefetch={false} href="/pacotes/novo">
          <Plus aria-hidden="true" /> Novo pacote
        </Link>
      </Button>
    ) : canReadSoldPackages(session.permissions) ? (
      <Button asChild>
        <Link href="/pacotes/vendidos" prefetch={false}>
          <Search aria-hidden="true" /> Localizar paciente
        </Link>
      </Button>
    ) : null;
    return (
      <div
        key={key}
        className="@container min-w-0 space-y-4 [overflow-wrap:anywhere] [&_button]:min-h-10 [&_button]:max-w-full [&_button]:motion-reduce:transition-none"
      >
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">{mainTitle}</h1>
            <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
              <Building2 aria-hidden="true" className="size-3.5 shrink-0" />
              {unit?.name}
              {pathname === "/pacotes" && <span className="border-l ps-2">Catálogo da rede</span>}
            </p>
          </div>
          {action ?? fallbackAction}
        </header>
        {banner}
        <nav aria-label="Pacotes" className="flex flex-wrap items-center gap-x-1 border-b">
          {areas.map(({ href, label, visible }, index) => {
            if (!visible) return null;
            const Icon = icons[index]!;
            return (
              <Link
                key={href}
                href={href}
                prefetch={false}
                aria-current={selected === href ? "page" : undefined}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-t-md border-b-2 border-transparent px-2 py-2 text-[13px] font-medium text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:border-primary aria-[current=page]:text-primary @[1000px]:px-3 @[1000px]:text-sm"
              >
                <Icon aria-hidden="true" className="hidden size-4 shrink-0 @[640px]:block" />
                {label}
              </Link>
            );
          })}
          {pathname === "/pacotes" && (
            <Button variant="ghost" size="sm" className="ms-auto text-xs text-muted-foreground" onClick={view.toggle}>
              Visão clássica
            </Button>
          )}
        </nav>
        {children}
      </div>
    );
  }
  return (
    <div className="min-w-0 space-y-6 break-words [&_button]:h-auto [&_button]:min-h-10 [&_button]:whitespace-normal">
      <PageHeader
        title={title}
        description="Pacotes de vacinação da rede"
        breadcrumb={[{ label: GROUPS.commercial }, { label: title }]}
      />
      {allowed ? (
        <div
          className="space-y-6"
          key={`${session.tenant.id}:${session.user.id}:${session.activeUnitId}:${session.permissions.join()}:${session.networkPermissions.join()}`}
        >
          <nav aria-label="Pacotes" className="flex flex-wrap gap-1 border-b">
            {links
              .filter((link) => link.visible)
              .map(({ href, label }) => (
                <Link
                  key={href}
                  href={href}
                  prefetch={false}
                  aria-current={pathname === href ? "page" : undefined}
                  className="inline-flex min-h-11 items-center rounded-t-lg border-b-2 border-transparent px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-[current=page]:border-primary aria-[current=page]:bg-muted aria-[current=page]:text-primary"
                >
                  {label}
                </Link>
              ))}
          </nav>
          {view.available && pathname === "/pacotes" && (
            <Button variant="outline" onClick={view.toggle}>
              Voltar à central de pacotes
            </Button>
          )}
          {children}
        </div>
      ) : (
        <EmptyState title="Você não tem acesso a esta área" description="Procure o administrador da rede." />
      )}
    </div>
  );
}
export function ageRange(p: Pick<C.VaccinePackage, "ageFromMonths" | "ageToMonths">) {
  const age = (n: number) =>
    n >= 12 && n % 12 === 0 ? `${n / 12} ${n === 12 ? "ano" : "anos"}` : `${n} ${n === 1 ? "mês" : "meses"}`;
  if (p.ageFromMonths === null && p.ageToMonths === null) return "Sem faixa";
  if (p.ageFromMonths === null) return `Até ${age(p.ageToMonths!)}`;
  if (p.ageToMonths === null) return `A partir de ${age(p.ageFromMonths)}`;
  return `De ${p.ageFromMonths} a ${p.ageToMonths} meses`;
}
export function Composition({ version, model = false }: { version: C.VaccinePackageVersion; model?: boolean }) {
  return (
    <div className="space-y-2">
      <p>Prazo de uso: {version.usageMonths === null ? "sem prazo" : `${version.usageMonths} meses`}</p>
      {model ? (
        <p>
          Uso na unidade da venda
          {version.units.length > 0
            ? ` e nas unidades adicionais indicadas (${version.units.map((u) => u.name).join(", ")}), conforme a regra de CNPJ da rede`
            : ""}
          .
        </p>
      ) : (
        <p>Unidades autorizadas: unidade da venda{version.units.map((u) => ` · ${u.name}`).join("")}</p>
      )}
      <ol className="list-inside list-decimal space-y-2">
        {version.items.map((i) => (
          <li key={i.position}>
            {i.vaccineName} × {i.doses} {i.doses === 1 ? "dose" : "doses"}
            {i.intervalDays !== null && ` · intervalo sugerido de ${i.intervalDays} dias`}
          </li>
        ))}
      </ol>
      <p className="text-sm text-muted-foreground">
        Total: {version.totalDoses} doses · Composição versão {version.number}
      </p>
    </div>
  );
}
export function PackageWarnings({ item }: { item: C.SaleItem }) {
  return item.package ? (
    <div aria-live="polite" className="space-y-2">
      <p>
        Composição versão {item.package.versionNumber} · Termo versão {item.package.termVersion}
      </p>
      {item.package.warnings.map((w) => (
        <p key={w} className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-warning">
          {C.PACKAGE_SALE_WARNING_LABELS[w]}
        </p>
      ))}
    </div>
  ) : null;
}
