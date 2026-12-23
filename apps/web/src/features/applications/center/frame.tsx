"use client";
import Link from "next/link";
import { useEffect, type MouseEvent, type ReactNode } from "react";
import {
  AlarmClock,
  Building2,
  CalendarDays,
  ClipboardList,
  HeartPulse,
  History,
  IdCard,
  LayoutDashboard,
  Network,
  Syringe,
} from "lucide-react";
import type { PermissionCode } from "@sl/contracts";
import { cn } from "cn";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
import { Loading } from "@/features/finance/workspace/ui";
import { useHydrated } from "@/hooks/use-hydrated";
import { useSession } from "@/lib/session/session-provider";
import { useCenterView } from "./rollout";
import { type CenterView, useCenterScope, useCenterUrl, viewHref } from "./url";

interface ViewInfo {
  id: CenterView;
  label: string;
  icon: typeof Syringe;
  /** Dados clínicos: quem só vende e agenda vê a fila e os retornos. */
  needs?: readonly PermissionCode[];
}
const CLINICAL = ["applications.read", "applications.write"] as const;
const VIEWS: readonly ViewInfo[] = [
  { id: "visao", label: "Visão geral", icon: LayoutDashboard },
  { id: "sala", label: "Sala de vacinação", icon: Syringe },
  { id: "retornos", label: "Aprazamentos", icon: AlarmClock },
  { id: "carteira", label: "Carteira digital", icon: IdCard, needs: ["applications.read"] },
  { id: "pendentes", label: "Doses pendentes", icon: ClipboardList },
  { id: "reacoes", label: "Reações e intercorrências", icon: HeartPulse, needs: ["applications.read"] },
  { id: "historico", label: "Histórico", icon: History, needs: ["applications.read"] },
];
const holds = (permissions: readonly PermissionCode[], codes: readonly PermissionCode[]) =>
  codes.some((c) => permissions.includes(c));
/** Quem aplica ou lê aplicações, e a recepção, que vende e agenda. A API confere de novo. */
export const seesCenter = (permissions: readonly PermissionCode[]) =>
  holds(permissions, CLINICAL) || (permissions.includes("sales.read") && permissions.includes("appointments.manage"));
export const allowedViews = (permissions: readonly PermissionCode[]) =>
  VIEWS.filter((v) => !v.needs || holds(permissions, v.needs));

/** Sem acesso, ou antes de o navegador conhecer o endereço, a moldura responde no lugar da tela. */
export function CenterGate({ children }: { children: ReactNode }) {
  const s = useSession();
  const hydrated = useHydrated();
  if (!s.activeUnitId || !seesCenter(s.permissions))
    return (
      <div className="space-y-6">
        <h1 className="text-xl font-bold tracking-tight sm:text-[28px]">Central de Vacinação</h1>
        <EmptyState
          title="Você não tem acesso a esta área"
          description="Seu papel não permite ver as doses desta unidade. Procure o administrador da rede."
        />
      </div>
    );
  if (!hydrated)
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-bold tracking-tight sm:text-[28px]">Central de Vacinação</h1>
        <Loading />
      </div>
    );
  return (
    <div key={[s.tenant.id, s.user.id, s.activeUnitId, s.permissions.join()].join(":")} className="@container min-w-0">
      <UnitReset />
      {children}
    </div>
  );
}
/** O que estava aberto era da unidade anterior. */
function UnitReset() {
  const { update } = useCenterUrl();
  useEffect(() => {
    const reset = () => update({ entitlementId: null, registro: null, reacao: null, escopo: null });
    window.addEventListener("unit-did-change", reset);
    return () => window.removeEventListener("unit-did-change", reset);
  }, [update]);
  return null;
}

export function CenterFrame({
  view,
  subtitle,
  action,
  children,
}: {
  view: CenterView;
  /** O que a tela mostra agora, depois da unidade. */
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const scope = useCenterScope();
  const center = useCenterView();
  const s = useSession();
  return (
    <div className="min-w-0 space-y-4 sm:space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight sm:text-[28px] sm:leading-9">Central de Vacinação</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            <span className="font-semibold text-foreground">{scope.label}</span>
            {subtitle ? <> · {subtitle}</> : null}
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 print:hidden">
          {scope.many && <ScopeSwitch />}
          {s.permissions.includes("appointments.read") && (
            <Button asChild variant="outline" className="bg-card">
              <Link href="/agendamentos">
                <CalendarDays aria-hidden="true" />
                Ver agenda
              </Link>
            </Button>
          )}
          {action}
        </div>
      </header>
      <Tabs view={view} />
      {children}
      <p className="pt-2 text-xs text-muted-foreground print:hidden">
        <button
          type="button"
          onClick={center.toggle}
          className="min-h-6 underline underline-offset-2 hover:text-foreground"
        >
          Usar a tela anterior de Aplicações
        </button>{" "}
        · os dados são os mesmos
      </p>
    </div>
  );
}

/** As visões, em linha quando cabem; no celular, numa lista de escolha. */
function Tabs({ view }: { view: CenterView }) {
  const s = useSession();
  const { go } = useCenterUrl();
  const views = allowedViews(s.permissions);
  const open = (id: CenterView) => (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    if (id !== view) go(id);
  };
  return (
    <nav aria-label="Áreas da Central de Vacinação" className="print:hidden">
      <div className="@4xl:hidden">
        <label htmlFor="central-area" className="sr-only">
          Área da Central
        </label>
        <select
          id="central-area"
          value={view}
          onChange={(e) => go(e.target.value as CenterView)}
          className="h-11 w-full rounded-lg border border-input bg-card px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring"
        >
          {views.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
        </select>
      </div>
      <ul className="hidden flex-wrap gap-x-1 border-b @4xl:flex">
        {views.map((v) => (
          <li key={v.id}>
            <Link
              href={viewHref(v.id)}
              prefetch={false}
              aria-current={v.id === view ? "page" : undefined}
              onClick={open(v.id)}
              className={cn(
                "-mb-px inline-flex h-11 items-center gap-2 border-b-2 px-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
                v.id === view
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
              )}
            >
              <v.icon className="size-4 shrink-0" aria-hidden="true" />
              {v.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
/** Uma unidade ou todas. O consolidado é só consulta: registrar exige a unidade de execução. */
function ScopeSwitch() {
  const scope = useCenterScope();
  return (
    <div
      role="group"
      aria-label="Unidades da consulta"
      className="inline-flex max-w-full rounded-lg border bg-card p-0.5"
    >
      {(
        [
          [false, scope.activeName, Building2],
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
