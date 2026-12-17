"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { StockPage, Section, Filter, useLoad, allPages, useCursor, ListState, Modal, dateTime } from "../shared";
import { useAutoRefresh } from "../center/common";
import { useStockLocation } from "../center/url";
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
  const { params, update } = useStockLocation();
  const selected = params.get("unidade");
  const unitId = selected === "0" ? "" : (units.find((u) => u.id === selected)?.id ?? active);
  const setUnit = (id: string) => update({ unidade: id || "0" });
  const [priority, setPriority] = useState("");
  const [kind, setKind] = useState("");
  const [history, setHistory] = useState<{ unitId: string; lotId: string }>();
  const state = useLoad(useCallback(() => stock.alerts({ unitId: unitId || undefined }), [stock, unitId]));
  useAutoRefresh(state.reload);
  const items = state.data?.items ?? [];
  const filtered = items.filter((a) => (!priority || a.priority === priority) && (!kind || a.kind === kind));
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" onClick={() => setHistory({ unitId: unitId || active, lotId: "" })}>
          Histórico de validade
        </Button>
        <Button variant="outline" onClick={state.reload} disabled={state.loading}>
          Atualizar alertas
        </Button>
        <Link className="underline" href="/estoque/alertas/regras">
          Regras dos alertas
        </Link>
      </div>
      {history && (
        <Modal
          title="Histórico de validade"
          description="Consulte a movimentação de cada lote, inclusive após a saída do alerta da fila."
          onClose={() => setHistory(undefined)}
        >
          <ExpiryHistory initial={history} />
        </Modal>
      )}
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
                          href={
                            a.entityType === "lot" && a.unitId
                              ? `/estoque/lotes?unidade=${a.unitId}&lote=${a.entityId}#${a.entityId}`
                              : alertHref(a)
                          }
                        >
                          {a.message}
                        </Link>
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {a.unitName ?? "Rede"} · {day(a.dueOn)}
                      </p>
                      {a.unitId && (a.kind === "lot_expiring" || a.kind === "lot_expired_with_balance") && (
                        <Button variant="outline" onClick={() => setHistory({ unitId: a.unitId!, lotId: a.entityId })}>
                          Histórico do lote
                        </Button>
                      )}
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

// O razão persiste mesmo depois que a causa deixa de existir. O alerta ativo
// é calculado pelo servidor e nunca é descartado localmente.
function ExpiryHistory({ initial }: { initial: { unitId: string; lotId: string } }) {
  const { stock, units } = useManagementScope();
  const [unitId, setUnit] = useState(initial.unitId);
  const [lotId, setLot] = useState(initial.lotId);
  const current = units.find((u) => u.id === unitId);
  const balances = useLoad(
    useCallback(
      () =>
        allPages((cursor) =>
          stock.balances({
            unitId,
            includeEmpty: "true",
            expiringWithinDays: Math.max(...C.STOCK_EXPIRY_ALERT_DAYS),
            cursor,
          }),
        ),
      [stock, unitId],
    ),
  );
  const lots = balances.data ?? [];
  const selected = lots.find((b) => b.lot.id === lotId);
  return (
    <div className="space-y-4">
      <Filter
        label="Unidade do histórico"
        value={unitId}
        onChange={(id) => {
          setLot("");
          setUnit(id);
        }}
        options={Object.fromEntries(units.map((u) => [u.id, u.name]))}
      />
      <ManagementState {...balances} />
      {balances.data && (
        <Filter
          label="Lotes vencidos ou a vencer em até 90 dias"
          value={lotId}
          onChange={setLot}
          options={{
            "": "Selecione um lote",
            ...Object.fromEntries(
              lots.map((b) => [
                b.lot.id,
                `${b.lot.lotNumber} · ${b.lot.product.tradeName} · ${day(b.lot.expiresOn)}${b.onHand === 0 ? " · Sem saldo" : ""}`,
              ]),
            ),
          }}
        />
      )}
      {balances.data && !lots.length && <p>Nenhum lote nesta faixa de validade.</p>}
      {selected && current && (
        <>
          <p className="rounded-lg bg-muted p-3 text-sm">
            {selected.lot.product.vaccineName} · {day(selected.lot.expiresOn)} ·{" "}
            {selected.onHand ? `${integer(selected.onHand)} doses físicas` : "Saldo zerado"}
          </p>
          <ExpiryMovements unitId={unitId} lotId={lotId} timezone={current.timezone} />
        </>
      )}
    </div>
  );
}
function ExpiryMovements({ unitId, lotId, timezone }: { unitId: string; lotId: string; timezone: string }) {
  const { stock } = useManagementScope();
  const list = useCursor(
    useCallback((cursor?: string) => stock.movements({ unitId, lotId, cursor, limit: 20 }), [stock, unitId, lotId]),
  );
  const delta = (n: number) => `${n > 0 ? "+" : ""}${integer(n)}`;
  return (
    <div className="space-y-3">
      <ol aria-label="Movimentação do lote" className="divide-y text-sm">
        {list.items.map((m) => (
          <li key={m.id} className="space-y-1 py-3">
            <strong>{C.STOCK_MOVEMENT_KIND_LABELS[m.kind]}</strong>
            <p className="text-muted-foreground">
              {dateTime(m.recorded.at, timezone)} · {m.recorded.name}
            </p>
            <p className="tabular-nums">
              Físico {delta(m.onHandDelta)} · Reservado {delta(m.reservedDelta)} · Bloqueado {delta(m.blockedDelta)}
            </p>
          </li>
        ))}
      </ol>
      <ListState list={list} />
      <Link className="inline-flex min-h-11 items-center underline" href={`/estoque/lotes/${lotId}/rastreio`}>
        Rastrear lote
      </Link>
    </div>
  );
}
