"use client";
import * as C from "@sl/contracts";
import { CircleAlert } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { problemMessage } from "@/lib/api/problem";
import { dateLabel, useStock } from "../shared";

export const integer = (value: number) => new Intl.NumberFormat("pt-BR").format(value);
export const day = (value: string | null) => (value ? dateLabel(value) : "—");
export function periodLabel(value: string) {
  const week = /^(\d{4})-W(\d{2})$/.exec(value);
  if (week) return `Semana ${Number(week[2])} de ${week[1]}`;
  if (/^\d{4}-\d{2}$/.test(value)) {
    const month = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(
      new Date(`${value}-01T12:00:00Z`),
    );
    return month.charAt(0).toUpperCase() + month.slice(1);
  }
  return day(value);
}
export function PriorityBadge({ priority }: { priority: C.StockAlertPriority }) {
  const colors = {
    critical: "bg-danger-soft text-danger",
    high: "bg-warning-soft text-warning",
    medium: "bg-info-soft text-info",
    info: "bg-muted text-foreground",
  };
  return (
    <span className={`inline-flex rounded-md px-2 py-1 text-xs font-semibold ${colors[priority]}`}>
      {C.STOCK_ALERT_PRIORITY_LABELS[priority]}
    </span>
  );
}
function ErrorState({ title, onRetry }: { title: string; onRetry: () => void }) {
  return (
    <div role="alert" className="surface flex min-h-64 flex-col items-center justify-center gap-3 p-6 text-center">
      <CircleAlert aria-hidden="true" className="size-8 text-danger" />
      <h2 className="font-semibold">{title}</h2>
      <p className="text-sm text-muted-foreground">Tente de novo para atualizar esta seleção.</p>
      <Button variant="outline" onClick={onRetry}>
        Tentar de novo
      </Button>
    </div>
  );
}
export function ManagementState({ loading, error, reload }: { loading: boolean; error?: unknown; reload: () => void }) {
  if (error) return <ErrorState title={problemMessage(error)} onRetry={reload} />;
  return loading ? (
    <div role="status" aria-label="Carregando dados">
      <Skeleton className="h-24 w-full motion-reduce:animate-none" />
    </div>
  ) : null;
}
export function More({ list }: { list: { next: string | null; busy: boolean; more: () => void } }) {
  return list.next ? (
    <Button variant="outline" loading={list.busy} onClick={list.more}>
      Carregar mais
    </Button>
  ) : null;
}
export function useManagementScope() {
  const context = useStock();
  const units = context.session.units.filter((u) =>
    (u.permissions ?? context.session.permissions).includes("stock.read"),
  );
  const anyPermission = (permission: C.PermissionCode) =>
    context.session.units.some((u) => (u.permissions ?? context.session.permissions).includes(permission));
  return { ...context, units, anyPermission };
}
