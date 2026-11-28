"use client";
import { useMemo, type ReactNode } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { PageHeader } from "@/components/ds/page-header";
import { EmptyState } from "@/components/ds/empty-state";
import { createPackagesData } from "./data";
export function usePackages() {
  const session = useSession();
  return useMemo(() => createPackagesData(session), [session]);
}
export function PackagesPage({
  title,
  manage = false,
  children,
}: {
  title: string;
  manage?: boolean;
  children: ReactNode;
}) {
  const session = useSession();
  const allowed = (manage ? session.networkPermissions : session.permissions).includes(
    manage ? "packages.manage" : "packages.read",
  );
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
          <nav aria-label="Pacotes" className="flex flex-wrap gap-4">
            <Link className="underline" href="/pacotes">
              Catálogo
            </Link>
            <Link className="underline" href="/pacotes/termo">
              Termo do pacote
            </Link>
            {session.permissions.some((p) => p === "sales.read" || p === "reports.read") && (
              <Link className="underline" href="/pacotes/relatorios">
                Relatórios
              </Link>
            )}
            {session.permissions.some((p) => p === "stock.read" || p === "sales.read" || p === "reports.read") && (
              <Link className="underline" href="/pacotes/demanda">
                Demanda para compras
              </Link>
            )}
          </nav>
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
