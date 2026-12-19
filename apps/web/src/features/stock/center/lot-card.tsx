"use client";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { dateTime, SupplyBadge } from "../shared";
import { count, day, money, number } from "./common";
const ledgerLabels: Record<keyof C.StockCenterLot["ledger"], string> = {
  received: "Recebido",
  applied: "Aplicado",
  transferredOut: "Transferido (saída)",
  transferredIn: "Transferido (entrada)",
  lost: "Perdido",
  adjusted: "Ajustado",
  returned: "Devolvido",
};
export function LotCard({
  item,
  financial,
  timezone,
  children,
  anchor = true,
}: {
  item: C.StockCenterLot;
  financial: boolean;
  timezone: string;
  children?: ReactNode;
  anchor?: boolean | string;
}) {
  const { lot, origin, ledger } = item;
  return (
    <article
      id={typeof anchor === "string" ? anchor : anchor ? lot.id : undefined}
      className="min-w-0 scroll-mt-6 space-y-4 rounded-xl border bg-card p-4 shadow-sm [overflow-wrap:anywhere] sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold">
            {lot.product.vaccineName} · {lot.lotNumber}
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {lot.product.tradeName} · {lot.product.manufacturer}
          </p>
          <p className="text-sm text-muted-foreground">{item.unitName}</p>
        </div>
        <SupplyBadge warning={item.band === "expired" || item.riskDoses > 0}>
          {C.STOCK_EXPIRY_BAND_LABELS[item.band]}
        </SupplyBadge>
      </div>
      <p className="text-sm">
        Validade {day(lot.expiresOn)} ·{" "}
        {item.daysToExpiry < 0
          ? `Vencido há ${number(Math.abs(item.daysToExpiry))} dias`
          : `${number(item.daysToExpiry)} dias para vencer`}
      </p>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {(
          [
            ["Físico", item.physical],
            ["Disponível", item.available],
            ["Reservado", item.reserved],
            ["Quarentena", item.quarantine],
            ["Vencido", item.expired],
          ] as const
        )
          .filter(([, v], i) => i < 2 || v !== 0)
          .map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="font-semibold tabular-nums">{count(value, "dose", "doses")}</dd>
            </div>
          ))}
      </dl>
      {item.blockOrigins.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {item.blockOrigins.map((o) => (
            <SupplyBadge key={o} warning>
              {C.STOCK_BLOCK_ORIGIN_LABELS[o]}
            </SupplyBadge>
          ))}
          {item.blockOrigins.includes("recall") && <SupplyBadge warning>Em recolhimento</SupplyBadge>}
        </div>
      )}
      <div className="border-t pt-3 text-sm">
        <h4 className="mb-1 font-medium">Origem</h4>
        {origin.kind === "receipt" ? (
          <p>
            Recebido de {origin.supplierName ?? "fornecedor não registrado"} · NF{" "}
            {origin.invoiceNumber ?? "não registrada"} de {day(origin.issuedOn)} · por{" "}
            {origin.receivedBy ?? "responsável não registrado"} em{" "}
            {origin.receivedAt ? dateTime(origin.receivedAt, timezone) : "data não registrada"}
          </p>
        ) : (
          <p>{origin.kind === "unknown" ? "Origem não registrada" : C.STOCK_LOT_ORIGIN_LABELS[origin.kind]}</p>
        )}
      </div>
      <div className="text-sm">
        <h4 className="mb-2 font-medium">Razão do lote</h4>
        <dl className="flex flex-wrap gap-x-5 gap-y-2">
          {(Object.keys(ledgerLabels) as (keyof typeof ledger)[])
            .filter((k) => ledger[k] !== 0)
            .map((k) => (
              <div key={k}>
                <dt className="text-xs text-muted-foreground">{ledgerLabels[k]}</dt>
                <dd>{count(ledger[k], "dose", "doses")}</dd>
              </div>
            ))}
        </dl>
        {!Object.values(ledger).some((v) => v !== 0) && (
          <p className="text-muted-foreground">Sem movimentação registrada</p>
        )}
      </div>
      {item.riskDoses > 0 && (
        <div className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm text-warning">
          <p className="font-medium">
            {number(item.riskDoses)} doses podem vencer antes do uso (saída média de {number(item.monthlyOutflow)}{" "}
            doses/mês)
          </p>
          {financial && item.money && (
            <p>
              Valor em risco: {money(item.money.riskValue)}
              {item.money.riskValue === null ? " · Sem custo" : ""}
            </p>
          )}
        </div>
      )}
      {financial && item.money && (
        <div className="border-t pt-3 text-sm">
          <dl className="grid gap-3 sm:grid-cols-3">
            {(
              [
                ["Custo unitário", money(item.money.unitCost, true)],
                ["Valor em estoque", money(item.money.costValue)],
                ["Valor de venda", money(item.money.saleValue)],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {item.money.unitCost === null ? (
            <p className="mt-3 text-muted-foreground">Sem custo informado; estas doses não entram no valor.</p>
          ) : (
            item.money.unknownCostDoses > 0 && (
              <p className="mt-3 text-muted-foreground">
                {count(item.money.unknownCostDoses, "dose sem custo não entra", "doses sem custo não entram")} no valor.
              </p>
            )
          )}
        </div>
      )}
      {children}
    </article>
  );
}
