"use client";
import Link from "next/link";
import * as C from "@sl/contracts";
import { forgetRemembered } from "@/features/finance/workspace/url";
import { alertHref } from "@/features/stock/center/alert-href";
import { Button } from "@/components/ui/button";

export function notificationHref(item: C.Notification): string {
  if (item.source === "stock") {
    if (!item.refId) return "/estoque";
    return alertHref({
      kind: item.kind,
      entityType: item.entityType,
      entityId: item.refId,
    });
  }
  if (item.source === "finance") return "/financeiro";
  if (item.source === "purchases") return "/compras/sugestao";
  if (item.source === "companies") return item.refId ? `/empresas/contratos/${item.refId}` : "/empresas/contratos";
  if (item.source === "official_records")
    return `/aplicacoes/envios?prazo=${item.kind === "send_late" ? "atrasadas" : "perto"}`;
  if (item.kind.startsWith("cash_")) return "/caixa";
  if (item.kind === "sale_request_pending") return "/vendas/aprovacoes";
  if (item.kind.startsWith("package_")) return "/pacotes";
  return item.refId ? `/vendas/${item.refId}` : "/vendas";
}

function notificationDate(value: string) {
  if (!value) return "Data não informada";
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00` : value);
  return Number.isNaN(date.getTime()) ? "Data não informada" : new Intl.DateTimeFormat("pt-BR").format(date);
}
const severityLabel = { info: "Informação", warning: "Atenção", critical: "Crítico" };
const severityClass = {
  info: "bg-info-soft text-info",
  warning: "bg-warning-soft text-warning",
  critical: "bg-danger-soft text-danger",
};
export function NotificationItems({ items, onNavigate }: { items: C.Notification[]; onNavigate?: () => void }) {
  if (!items.length)
    return <p className="py-8 text-center text-sm text-muted-foreground">Nenhum aviso nesta unidade.</p>;
  return (
    <ul aria-label="Avisos da unidade" className="min-w-0 divide-y rounded-lg border bg-card text-card-foreground">
      {items.map((item) => (
        <li key={item.key} className="min-w-0 space-y-2 p-4 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold">{C.NOTIFICATION_SOURCE_LABELS[item.source]}</span>
            <span className={`rounded px-2 py-1 font-medium ${severityClass[item.severity]}`}>
              {severityLabel[item.severity]}
            </span>
            {!item.seen && <span className="font-semibold">Não visto</span>}
          </div>
          <Link
            href={notificationHref(item)}
            onClick={() => {
              if (item.source === "official_records") forgetRemembered("envio-datasus");
              onNavigate?.();
            }}
            className="block rounded text-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
          >
            {item.message}
          </Link>
          <p className="text-xs text-muted-foreground">
            {item.unitName ?? "Rede inteira"} · <time dateTime={item.at || undefined}>{notificationDate(item.at)}</time>
          </p>
        </li>
      ))}
    </ul>
  );
}
export function NotificationError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <p role="alert" className="text-sm">
        {message}
      </p>
      <Button variant="outline" onClick={retry}>
        Tentar de novo
      </Button>
    </div>
  );
}
