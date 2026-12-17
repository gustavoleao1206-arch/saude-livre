"use client";
import Link from "next/link";
import { useCallback } from "react";
import * as C from "@sl/contracts";
import { Section, useLoad, dateLabel } from "../shared";
import { CenterFilters, CenterState, Metric, count, money, number, percent, useCenter, useAutoRefresh } from "./common";
import { CenterCharts } from "./charts";
import { DailySummary } from "../management/daily-summary";
import { PriorityBadge } from "../management/common";
import { alertHref } from "./alert-href";

export function StockDashboard() {
  const center = useCenter(false);
  const { data, stock, activeUnitId, unitId, href } = center;
  const alerts = useLoad(
    useCallback(() => stock.alerts({ unitId: unitId ?? activeUnitId }), [stock, unitId, activeUnitId]),
  );
  const summary = useLoad(useCallback(() => stock.dailySummary({ unitId }), [stock, unitId]));
  const { reload: reloadSummary } = summary;
  const { reload: reloadData } = data;
  const { reload: reloadAlerts } = alerts;
  useAutoRefresh(
    useCallback(() => {
      reloadData();
      reloadAlerts();
      reloadSummary();
    }, [reloadData, reloadAlerts, reloadSummary]),
  );
  const result = data.data;
  const q = result?.kpis.quantity;
  const m = result?.scope.financial ? result.kpis.money : null;
  const g = result?.kpis.management;
  const current = (filters: Record<string, string> = {}) => href("/estoque/atual", filters);
  const lots = (filters: Record<string, string> = {}) => href("/estoque/lotes", filters);
  const quantities: [string, keyof C.StockCenterKpis["quantity"], string, string][] = [
    ["Vacinas ativas", "vaccines", "/catalogo", "Vacinas no catálogo"],
    ["Doses físicas", "physical", current(), "Doses presentes na unidade"],
    ["Disponíveis", "available", current({ situacao: "available" }), "Doses livres para uso"],
    ["Reservadas", "reserved", current({ situacao: "reserved" }), "Doses vinculadas a reservas"],
    ["Em quarentena", "quarantine", current({ situacao: "quarantine" }), "Doses bloqueadas"],
    [
      "Cadastro pendente",
      "pendingRegistration",
      "/estoque/cadastro-pendente",
      "Doses bloqueadas até completar o cadastro",
    ],
    ["Vencidas", "expired", lots({ faixa: "expired" }), "Doses com validade encerrada"],
    ["Em trânsito", "inTransit", "/estoque/transferencias", "Doses a caminho"],
    ["Vencem em até 30 dias", "expiringSoon", lots({ faixa: "d0_7,d8_15,d16_30" }), "Doses ainda válidas"],
    ["Sem estoque", "out", current({ situacao: "out" }), "Combinações de unidade e vacina"],
    ["Críticas", "critical", current({ situacao: "critical" }), "Combinações de unidade e vacina"],
    ["Baixas", "low", current({ situacao: "low" }), "Combinações de unidade e vacina"],
    ["Excesso", "excess", current({ situacao: "excess" }), "Combinações de unidade e vacina"],
  ];
  return (
    <>
      <CenterFilters
        center={center}
        onRefresh={() => {
          alerts.reload();
          summary.reload();
        }}
      />
      <DailySummary
        state={summary}
        unit={unitId ?? "0"}
        timezone={center.session.units.find((u) => u.id === unitId)?.timezone ?? center.timezone}
      />
      <CenterState state={data} />
      {q && (
        <Section title="Quantidades">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {quantities.map(([label, key, target, help]) => (
              <Metric key={key} label={label} value={number(q[key])} href={target} help={help} />
            ))}
          </div>
        </Section>
      )}
      {m && (
        <Section title="Valores">
          <p className="text-sm text-muted-foreground">
            O valor de venda e o lucro potencial usam o preço vigente. A receita realizada aparece em{" "}
            <Link
              className="font-medium text-link underline"
              href={`/estoque/rentabilidade?unitId=${unitId ?? "0"}&periodDays=${center.periodDays}`}
            >
              Rentabilidade
            </Link>
            .
          </p>
          {(m.unknownCostDoses > 0 || m.unpricedDoses > 0) && (
            <div className="rounded-lg border bg-muted/40 p-3 text-sm space-y-2">
              {m.unknownCostDoses > 0 && (
                <p>
                  <Link className="underline" href={href("/estoque", { filtro: "missing" })}>
                    {count(
                      m.unknownCostDoses,
                      "dose sem custo de entrada não entra",
                      "doses sem custo de entrada não entram",
                    )}{" "}
                    no valor
                  </Link>
                  .
                </p>
              )}
              {m.unpricedDoses > 0 && (
                <p>
                  <Link className="underline" href="/vendas/precos">
                    {count(m.unpricedDoses, "dose sem preço de venda vigente", "doses sem preço de venda vigente")}
                  </Link>
                  .
                </p>
              )}
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Metric
              label="Valor em estoque (custo)"
              value={m.unknownCostDoses > 0 && q?.physical === m.unknownCostDoses ? "A verificar" : money(m.costValue)}
              help={m.unknownCostDoses ? "Valor parcial · faltam custos" : "Custo das doses físicas"}
              href={current()}
            />
            <Metric
              label="Valor de venda potencial"
              value={m.unpricedDoses > 0 && q?.physical === m.unpricedDoses ? "A verificar" : money(m.saleValue)}
              help={m.unpricedDoses ? "Potencial parcial · faltam preços" : "Ao preço vigente"}
              href={current()}
            />
            <Metric
              label="Capital imobilizado"
              value={money(m.immobilizedValue)}
              href={current({ situacao: "quarantine,expired,no_movement" })}
            />
            <Metric
              label="Lucro bruto potencial"
              value={
                q?.physical && (q.physical === m.unknownCostDoses || q.physical === m.unpricedDoses)
                  ? "A verificar"
                  : money(m.grossProfit)
              }
              help={m.unknownCostDoses || m.unpricedDoses ? "Potencial parcial" : undefined}
              href={current()}
            />
            <Metric
              label="Margem bruta ponderada"
              value={percent(m.weightedMarginPct)}
              help={
                m.weightedMarginPct === null
                  ? "Sem venda com custo e preço conhecidos"
                  : "Ponderada pelo valor de venda"
              }
              href={current()}
            />
            <Metric
              label="Margem de contribuição"
              value={percent(m.contributionMarginPct)}
              help={m.contributionMarginPct === null ? "Aguardando tributos e taxas" : "Conforme o cadastro fiscal"}
              href={`/estoque/rentabilidade?unitId=${unitId ?? "0"}&periodDays=${center.periodDays}`}
            />
            <Metric label="Valor reservado" value={money(m.reservedValue)} href={current({ situacao: "reserved" })} />
            <Metric label="Valor a vencer" value={money(m.expiringValue)} href={lots({ faixa: "d0_7,d8_15,d16_30" })} />
            <Metric
              label="Valor em quarentena"
              value={money(m.quarantineValue)}
              href={current({ situacao: "quarantine" })}
            />
            <Metric label="Valor vencido" value={money(m.expiredValue)} href={lots({ faixa: "expired" })} />
            <Metric label="Perdas no período" value={money(m.lossValue)} href="/estoque/bloqueios" />
          </div>
        </Section>
      )}
      {g && (
        <Section title="Gestão">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Metric
              label="Giro no período"
              value={number(g.turnover)}
              href={current({ ordenar: "outflowDoses" })}
              help={g.turnover === null ? "Sem base de estoque médio no período" : "Saídas sobre estoque físico médio"}
            />
            <Metric
              label="Cobertura média (dias)"
              value={number(g.coverageDays)}
              href={current({ ordenar: "coverageDays" })}
              help={g.coverageDays === null ? "Sem saída no período" : "Pela saída média diária"}
            />
            <Metric
              label={`Risco de ruptura em ${C.STOCK_CENTER_RULES.ruptureSoonDays} dias`}
              value={number(g.ruptureSoon)}
              href={current({ ordenar: "ruptura" })}
              help="Ver estoque pela data de ruptura"
            />
            <Metric label="Sem movimentação" value={number(g.noMovement)} href={current({ situacao: "no_movement" })} />
            <Metric
              label="Pedidos de compra pendentes"
              value={number(g.pendingPurchaseOrders)}
              help={count(g.pendingPurchaseDoses, "dose a receber", "doses a receber")}
              href="/compras"
            />
            <Metric
              label="Transferências pendentes"
              value={number(g.pendingTransfers)}
              href={href("/estoque/transferencias", { abertas: "1" })}
            />
            <Metric
              label="Perdas (doses)"
              value={number(g.lossDoses)}
              help={`Índice: ${percent(g.lossIndexPct)}${g.lossIndexPct === null ? " · Sem aplicações ou perdas no período" : ""}`}
              href="/estoque/bloqueios"
            />
          </div>
        </Section>
      )}
      {result && <CenterCharts data={result} href={href} />}
      <Section title="Alertas">
        <Link className="underline" href="/estoque/alertas">
          Ver todos os alertas
        </Link>
        {!unitId && (
          <p className="text-sm text-muted-foreground">
            Alertas da unidade ativa: {center.session.units.find((u) => u.id === activeUnitId)?.name}.
          </p>
        )}
        <CenterState state={alerts} />
        <ul className="divide-y">
          {alerts.data?.items.map((a) => (
            <li key={a.key} className="flex flex-wrap gap-3 py-3">
              <PriorityBadge priority={a.priority} />
              <Link className="underline focus-visible:outline-2 focus-visible:outline-ring" href={alertHref(a)}>
                {a.message}
                {a.dueOn ? ` · ${dateLabel(a.dueOn)}` : ""}
              </Link>
            </li>
          ))}
        </ul>
        {alerts.data && !alerts.data.items.length && <p>Nenhum alerta nesta unidade.</p>}
      </Section>
    </>
  );
}
