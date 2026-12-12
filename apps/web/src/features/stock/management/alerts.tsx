"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { StockPage, Section, Filter, useLoad } from "../shared";
import { alertHref } from "../center/alert-href";
import { day, integer, ManagementState, PriorityBadge, useManagementScope } from "./common";
export function AlertsPage() {
  return (
    <StockPage title="Central de alertas">
      <Alerts />
    </StockPage>
  );
}
function Alerts() {
  const { stock, unitId: active, units } = useManagementScope();
  const [unitId, setUnit] = useState(active);
  const [priority, setPriority] = useState("");
  const [kind, setKind] = useState("");
  const state = useLoad(useCallback(() => stock.alerts({ unitId: unitId || undefined }), [stock, unitId]));
  const items = state.data?.items ?? [];
  const filtered = items.filter((a) => (!priority || a.priority === priority) && (!kind || a.kind === kind));
  return (
    <>
      <Link className="underline" href="/estoque/alertas/regras">
        Regras dos alertas
      </Link>
      <Section title="Filtros">
        <div className="grid gap-4 md:grid-cols-3">
          <Filter
            label="Unidade"
            value={unitId}
            onChange={setUnit}
            options={{ "": "Todas as unidades", ...Object.fromEntries(units.map((u) => [u.id, u.name])) }}
          />
          <Filter
            label="Prioridade"
            value={priority}
            onChange={setPriority}
            options={{ "": "Todas as prioridades", ...C.STOCK_ALERT_PRIORITY_LABELS }}
          />
          <Filter
            label="Tipo"
            value={kind}
            onChange={setKind}
            options={{ "": "Todos os tipos", ...C.STOCK_ALERT_KIND_LABELS }}
          />
        </div>
      </Section>
      <ManagementState {...state} />
      {state.data && (
        <>
          <div aria-label="Contadores por prioridade" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {C.STOCK_ALERT_PRIORITIES.map((p) => (
              <Button
                key={p}
                variant={priority === p ? "default" : "outline"}
                aria-pressed={priority === p}
                className="h-auto min-h-16 flex-wrap"
                onClick={() => setPriority(priority === p ? "" : p)}
              >
                {C.STOCK_ALERT_PRIORITY_LABELS[p]} ·{" "}
                {integer(items.filter((a) => a.priority === p && (!kind || a.kind === kind)).length)}
              </Button>
            ))}
          </div>
          {!filtered.length && <p role="status">Nenhum alerta com estes filtros</p>}
          {C.STOCK_ALERT_PRIORITIES.map((p) => {
            const group = filtered.filter((a) => a.priority === p);
            return group.length ? (
              <Section key={p} title={C.STOCK_ALERT_PRIORITY_LABELS[p]}>
                <ul className="divide-y">
                  {group.map((a) => (
                    <li key={a.key} className="space-y-2 py-4 break-words">
                      <PriorityBadge priority={a.priority} />
                      <p>
                        <Link
                          className="underline focus-visible:outline-2 focus-visible:outline-ring"
                          href={alertHref(a)}
                        >
                          {a.message}
                        </Link>
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {a.unitName ?? "Rede"} · {day(a.dueOn)}
                      </p>
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null;
          })}
        </>
      )}
    </>
  );
}
