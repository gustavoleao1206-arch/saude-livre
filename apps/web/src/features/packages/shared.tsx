"use client";
import { useMemo, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { PageHeader } from "@/components/ds/page-header";
import { EmptyState } from "@/components/ds/empty-state";
import { createPackagesData } from "./data";
export function usePackages() {
  const session = useSession();
  return useMemo(() => createPackagesData(session), [session]);
}
export function canReadPackageDemand(permissions: C.PermissionCode[]) {
  return permissions.some((p) => p === "stock.read" || p === "sales.read" || p === "reports.read");
}
export function PackagesPage({
  title,
  manage = false,
  demand = false,
  children,
}: {
  title: string;
  manage?: boolean;
  demand?: boolean;
  children: ReactNode;
}) {
  const session = useSession();
  const pathname = usePathname();
  const canRead = session.permissions.includes("packages.read");
  const canDemand = canReadPackageDemand(session.permissions);
  const allowed = manage ? session.networkPermissions.includes("packages.manage") : demand ? canDemand : canRead;
  const links = [
    { href: "/pacotes", label: "Catálogo", visible: canRead },
    { href: "/pacotes/termo", label: "Termo do pacote", visible: canRead },
    { href: "/pacotes/demanda", label: "Demanda para compras", visible: canDemand },
  ];
  return (
    <div className="min-w-0 space-y-6 break-words [&_button]:h-auto [&_button]:min-h-10 [&_button]:whitespace-normal">
      <PageHeader
        title={title}
        description="Pacotes de vacinação da rede"
        breadcrumb={[{ label: "Comercial" }, { label: title }]}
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
          {session.permissions.includes("reports.read") && (
            <Link
              href="/relatorios/pacotes"
              prefetch={false}
              className="inline-flex min-h-6 items-center rounded text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              Relatórios dos pacotes em Gestão › Relatórios
            </Link>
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
export function Composition({ version }: { version: C.VaccinePackageVersion }) {
  return (
    <div className="space-y-2">
      <p>Prazo de uso: {version.usageMonths === null ? "sem prazo" : `${version.usageMonths} meses`}</p>
      <p>Unidades autorizadas: unidade da venda{version.units.map((u) => ` · ${u.name}`).join("")}</p>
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
