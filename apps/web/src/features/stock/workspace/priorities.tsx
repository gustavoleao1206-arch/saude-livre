"use client";
import Link from "next/link";
import { useState } from "react";
import { ChevronDown, ChevronRight, TriangleAlert, ClipboardList } from "lucide-react";
import * as C from "@sl/contracts";
import { unitsWithPermission } from "@/lib/session/unit-permissions";
import { useStock } from "../shared";
import { alertHref } from "../center/alert-href";
import { number, count, day } from "../center/common";
import { colors, priorityURL, unitName, uiScope } from "./model";

export type Issue = {
  key: string;
  unit: string | null;
  kind: C.StockAlertKind | "cost";
  priority: C.StockAlertPriority;
  due: string | null;
  items: { id: string; title: string; href: string; vaccine?: string | null; doses?: number }[];
};
export function groupIssues(w: C.StockWorkspace, alerts: C.StockAlert[], financial: boolean) {
  const groups = new Map<string, Issue>();
  const names = new Map(w.catalog.map((v) => [v.id, v.name]));
  const lots = new Map(w.lots.map((b) => [b.unitId + "." + b.lot.id, b]));
  const rank = (p: C.StockAlertPriority) => C.STOCK_ALERT_PRIORITIES.indexOf(p);
  function add(
    unit: string | null,
    kind: Issue["kind"],
    priority: Issue["priority"],
    due: string | null,
    item: Issue["items"][number],
  ) {
    const key = [unit, kind].join(".");
    if (!groups.has(key)) groups.set(key, { key, unit, kind, priority, due, items: [] });
    const issue = groups.get(key)!;
    if (issue.items.some((i) => i.id === item.id)) return;
    if (rank(priority) < rank(issue.priority)) issue.priority = priority;
    if (due && (!issue.due || issue.due > due)) issue.due = due;
    issue.items.push(item);
  }
  const registrations = new Map(
    alerts
      .filter((a) => a.kind === "registration_pending")
      .map((a) => [a.unitId + "." + (a.vaccineId ?? a.entityId), a.priority]),
  );
  for (const p of w.pending) {
    const label = names.get(p.vaccineId) ?? "Cadastro incompleto";
    const title = label + (p.lotNumber ? " · Lote " + p.lotNumber : "") + (p.expiresOn ? " · " + day(p.expiresOn) : "");
    const item = { id: p.id, title, vaccine: p.vaccineId, doses: p.doses, href: priorityURL(p.unitId, p.vaccineId) };
    add(
      p.unitId,
      "registration_pending",
      p.daysToExpiry !== null && p.daysToExpiry < 0
        ? "critical"
        : (registrations.get(p.unitId + "." + p.vaccineId) ?? "high"),
      p.expiresOn,
      item,
    );
    if (financial && p.money?.costValue === null)
      add(p.unitId, "cost", "medium", null, { ...item, href: priorityURL(p.unitId, p.vaccineId, true) });
  }
  if (financial)
    for (const b of w.lots)
      if (b.money?.costValue === null)
        add(b.unitId, "cost", "medium", null, {
          id: b.lot.id,
          title: b.lot.product.vaccineName + " · Lote " + b.lot.lotNumber,
          vaccine: b.lot.product.vaccineId,
          doses: b.physical,
          href: "/estoque/lotes?unidade=" + b.unitId + "&lote=" + b.lot.id,
        });
  for (const a of alerts) {
    if (a.kind === "registration_pending" && groups.has(a.unitId + ".registration_pending")) continue;
    const lot =
      a.entityType === "lot" || a.entityType === "balance" ? lots.get(a.unitId + "." + a.entityId) : undefined;
    const href = lot
      ? "/estoque/lotes?unidade=" + lot.unitId + "&lote=" + lot.lot.id
      : alertHref(a) + (a.entityType === "vaccine" && a.unitId ? "&unidade=" + a.unitId : "");
    add(a.unitId, a.kind, a.priority, a.dueOn, {
      id: a.key,
      title: a.message,
      href,
      vaccine: a.vaccineId ?? lot?.lot.product.vaccineId,
      doses: lot?.physical,
    });
  }
  const impact = (g: Issue) => g.items.reduce((n, v) => n + (v.doses ?? 1), 0);
  return [...groups.values()].sort(
    (a, b) =>
      rank(a.priority) - rank(b.priority) || (a.due ?? "z").localeCompare(b.due ?? "z") || impact(b) - impact(a),
  );
}
export function Priorities({ w, groups, unit }: { w: C.StockWorkspace; groups: Issue[]; unit?: string }) {
  const [all, setAll] = useState(false);
  const { session } = useStock();
  const critical = groups.filter((g) => g.priority === "critical").length;
  const size = Math.max(1, critical);
  const hidden = groups.length - size;
  return (
    <section aria-label="Prioridades" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          Prioridades{" "}
          {groups.length > 0 && <span className="rounded-md bg-muted px-2 py-0.5 text-xs">{groups.length}</span>}
        </h2>
        <div className="flex flex-wrap gap-4 text-sm font-medium text-link">
          <Link href="/estoque/aprovacoes" className="inline-flex items-center gap-1.5 hover:underline">
            <ClipboardList className="size-4" />
            Aprovações
          </Link>
          {hidden > 0 ? (
            <button
              onClick={() => setAll(!all)}
              aria-expanded={all}
              className="inline-flex items-center gap-1 hover:underline"
            >
              {all ? "Ver menos" : "Ver todas"}
              <ChevronDown className={"size-4 " + (all ? "rotate-180" : "")} />
            </button>
          ) : (
            <Link href={"/estoque/alertas?" + uiScope(unit)}>Ver todas</Link>
          )}
        </div>
      </div>
      {groups.slice(0, all ? undefined : size).map((g) => {
        const pending = g.kind === "registration_pending";
        const cost = g.kind === "cost";
        const canEdit = unitsWithPermission(session, "stock.receive").some((u) => u.id === g.unit);
        const title = pending
          ? "Cadastro incompleto"
          : cost
            ? "Custo não informado"
            : C.STOCK_ALERT_KIND_LABELS[g.kind as C.StockAlertKind];
        const vaccines = new Set(g.items.map((i) => i.vaccine).filter(Boolean)).size;
        const total = g.items.every((i) => i.doses !== undefined)
          ? g.items.reduce((sum, i) => sum + i.doses!, 0)
          : null;
        const action =
          pending && canEdit
            ? "Regularizar agora"
            : cost && canEdit && g.items.every((i) => i.href.includes("semCusto"))
              ? "Informar custos"
              : g.kind.startsWith("transfer_")
                ? "Conferir transferência"
                : g.kind.includes("approval")
                  ? "Conferir aprovação"
                  : g.kind.startsWith("lot_")
                    ? "Conferir lote"
                    : "Conferir";
        const target =
          pending && g.unit
            ? priorityURL(g.unit)
            : cost && g.unit && action === "Informar custos"
              ? priorityURL(g.unit, undefined, true)
              : g.kind === "stock_request_pending" && g.unit
                ? "/estoque/aprovacoes?unidade=" + g.unit + "#" + g.items[0]!.href.split("#").at(-1)
                : g.items[0]!.href;
        const tone = g.priority === "critical" ? "danger" : g.priority === "high" ? "warning" : "info";
        const products = new Map<string, { title: string; qty: number }>();
        if (pending)
          for (const i of g.items) {
            const value = products.get(i.vaccine!) ?? { title: i.title.split(" · ")[0]!, qty: 0 };
            value.qty += i.doses ?? 0;
            products.set(i.vaccine!, value);
          }
        const top = [...products.values()].sort((a, b) => b.qty - a.qty).slice(0, 2);
        const qty = top.reduce((a, b) => a + b.qty, 0);
        return (
          <article
            key={g.key}
            className={
              "rounded-xl border bg-card px-3 py-2 sm:px-4 sm:py-3 " +
              (tone === "danger" ? "border-danger/45" : tone === "warning" ? "border-warning/40" : "border-info/30")
            }
          >
            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              <span className={"grid size-10 place-items-center rounded-xl " + colors[tone]}>
                <TriangleAlert className="size-5" />
              </span>
              <div className="min-w-0 flex-1 basis-48">
                <h3 className="flex flex-wrap items-center gap-2 font-semibold">
                  {title}
                  <span className={"rounded px-2 py-0.5 text-xs " + colors[tone]}>
                    {C.STOCK_ALERT_PRIORITY_LABELS[g.priority]}
                  </span>
                </h3>
                <p className="mt-0.5 text-sm">
                  {g.unit ? unitName(w, g.unit) : "Rede"}
                  {total !== null && " · " + count(total, "dose", "doses")}
                  {vaccines > 0 && " · " + count(vaccines, "vacina", "vacinas")}
                  {g.due && " · " + day(g.due)}
                </p>
              </div>
              <div className="min-w-0 flex-1 basis-64 text-sm text-muted-foreground">
                {pending
                  ? "Informe apresentação, lote e validade."
                  : cost
                    ? "Capital parcial. Confira os documentos de origem."
                    : g.items[0]!.title === title
                      ? "Confira os registros afetados e as restrições."
                      : g.items[0]!.title}
                {pending && total && top.length === 2 && (
                  <div className="text-xs font-medium text-foreground">
                    {top.map((v) => v.title + " (" + number(v.qty) + ")").join(" e ")} · {number((qty / total) * 100)}%
                  </div>
                )}
              </div>
              <Link
                href={target}
                className={
                  "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold hover:underline " +
                  colors[tone]
                }
              >
                {action}
                <ChevronRight className="size-4" />
              </Link>
            </div>
            <details className="group mt-1">
              <summary className="w-fit cursor-pointer text-xs font-semibold text-link hover:underline sm:ml-[52px]">
                Ver {count(g.items.length, "registro", "registros")}
              </summary>
              <ul className="mt-2 grid gap-x-6 text-sm md:grid-cols-2">
                {[...g.items]
                  .sort((a, b) => (b.doses ?? 0) - (a.doses ?? 0))
                  .map((i) => (
                    <li key={i.id} className="border-t py-2">
                      <Link className="flex justify-between gap-2 hover:underline" href={i.href}>
                        {i.title}
                        {i.doses !== undefined && (
                          <strong className="whitespace-nowrap">{count(i.doses, "dose", "doses")}</strong>
                        )}
                      </Link>
                    </li>
                  ))}
              </ul>
            </details>
          </article>
        );
      })}
      {all && (
        <Link className="text-sm text-link hover:underline" href={"/estoque/alertas?" + uiScope(unit)}>
          Consultar alertas e histórico
        </Link>
      )}
    </section>
  );
}
