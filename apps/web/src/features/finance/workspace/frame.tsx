"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { ArrowLeft, Building2, Network } from "lucide-react";
import type { PermissionCode } from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import { useHydrated } from "@/hooks/use-hydrated";
import { useSession } from "@/lib/session/session-provider";
import { cn } from "cn";
import { useFinanceView } from "./rollout";
import { useFinanceScope, useFinanceUrl } from "./url";
import { Loading } from "./ui";

/** A tela nova onde ela está ligada; na outra unidade, ou para quem voltou à anterior, a tela de sempre. */
export function FinanceSwitch({ next, classic }: { next: ReactNode; classic: ReactNode }) {
  return useFinanceView().enabled ? next : classic;
}

/** Quem não lê o Financeiro não vê a tela; a unidade ou o papel que mudam começam a tela do zero. */
export function FinanceGate({
  permission = "finance.read",
  network = false,
  title,
  children,
}: {
  permission?: PermissionCode;
  network?: boolean;
  title: string;
  children: ReactNode;
}) {
  const s = useSession();
  const hydrated = useHydrated();
  if (!(network ? s.networkPermissions : s.permissions).includes(permission))
    return (
      <div className="space-y-6">
        <h1 className="text-xl font-bold tracking-tight sm:text-[28px]">{title}</h1>
        <EmptyState
          title="Você não tem acesso a esta área"
          description={
            network
              ? "Esta tela junta todas as unidades e só abre para quem cuida da rede. Procure o administrador."
              : "Seu papel não permite acessar esta área. Procure o administrador da rede."
          }
        />
      </div>
    );
  // Os filtros vêm do endereço, que só o navegador conhece: até lá, o esqueleto da tela.
  if (!hydrated)
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-bold tracking-tight sm:text-[28px]">{title}</h1>
        <Loading />
      </div>
    );
  return (
    <div
      key={[s.tenant.id, s.user.id, s.activeUnitId, s.permissions.join(), s.networkPermissions.join()].join(":")}
      className="@container min-w-0"
    >
      <UnitReset />
      {children}
    </div>
  );
}
/** Ao trocar a unidade ativa, o que estava aberto era da unidade anterior. */
function UnitReset() {
  const { update } = useFinanceUrl();
  useEffect(() => {
    const reset = () => update({ conta: null, aberto: null });
    window.addEventListener("unit-did-change", reset);
    return () => window.removeEventListener("unit-did-change", reset);
  }, [update]);
  return null;
}

const PARENTS: readonly (readonly [string, string, string])[] = [
  ["/financeiro/contas/", "/financeiro/contas", "Contas e extratos"],
  ["/financeiro/saldo-inicial", "/financeiro/contas", "Contas e extratos"],
  ["/financeiro/despesas-fixas/", "/financeiro/despesas-fixas", "Despesas fixas"],
  ["/financeiro/categorias", "/financeiro/configuracoes", "Configurações"],
  ["/financeiro/adquirentes", "/financeiro/configuracoes", "Configurações"],
  ["/financeiro/unidade", "/financeiro/configuracoes", "Configurações"],
];

export function FinanceFrame({
  title,
  description,
  scoped = false,
  every = false,
  back,
  action,
  toggle = true,
  children,
}: {
  title: string;
  /** Uma linha: o que a tela mostra agora. */
  description?: ReactNode;
  /** Mostra a escolha entre a unidade ativa e todas. */
  scoped?: boolean;
  /** A tela não se divide por unidade: diz que junta todas as que a pessoa vê. */
  every?: boolean;
  back?: { href: string; label: string };
  action?: ReactNode;
  /** O atalho para a tela anterior, só nas telas que têm as duas versões. */
  toggle?: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname() ?? "";
  const view = useFinanceView();
  const scope = useFinanceScope();
  const parent = PARENTS.find(([path]) => pathname.startsWith(path));
  const up = back ?? (parent && { href: parent[1], label: parent[2] });
  return (
    <div className="min-w-0 space-y-4 sm:space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          {up && (
            <Link
              href={up.href}
              className="mb-1 inline-flex min-h-6 items-center gap-1.5 text-sm font-medium text-link hover:underline"
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
              {up.label}
            </Link>
          )}
          <h1 className="text-xl font-bold tracking-tight sm:text-[28px] sm:leading-9">{title}</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {scoped || !description ? <span className="font-medium text-foreground">{scope.label}</span> : null}
            {every && scope.network ? (
              <span className="font-medium text-foreground">Todas as unidades que você vê</span>
            ) : null}
            {(scoped || (every && scope.network)) && description ? " · " : null}
            {description}
          </p>
        </div>
        {(action || (scoped && scope.network)) && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {scoped && scope.network && <ScopeSwitch />}
            {action}
          </div>
        )}
      </header>
      {children}
      {toggle && (
        <p className="pt-2 text-xs text-muted-foreground print:hidden">
          <button
            type="button"
            onClick={view.toggle}
            className="min-h-6 underline underline-offset-2 hover:text-foreground"
          >
            Usar a tela anterior do Financeiro
          </button>{" "}
          · os dados são os mesmos
        </p>
      )}
    </div>
  );
}

/** Uma unidade ou todas. O consolidado é só consulta: cada lançamento continua numa unidade. */
function ScopeSwitch() {
  const scope = useFinanceScope();
  const s = useSession();
  const active = s.units.find((u) => u.id === s.activeUnitId)?.name ?? "Unidade ativa";
  return (
    <div
      role="group"
      aria-label="Unidades da consulta"
      className="inline-flex max-w-full rounded-lg border bg-card p-0.5"
    >
      {(
        [
          [false, active, Building2],
          [true, "Todas as unidades", Network],
        ] as const
      ).map(([all, label, Icon]) => (
        <button
          key={String(all)}
          type="button"
          aria-pressed={scope.all === all}
          onClick={() => scope.setAll(all)}
          className={cn(
            "inline-flex h-9 min-w-0 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
            scope.all === all
              ? "bg-secondary text-secondary-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Icon className="size-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{label}</span>
        </button>
      ))}
    </div>
  );
}
