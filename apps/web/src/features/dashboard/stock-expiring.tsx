"use client";
import Link from "next/link";
import { useCallback } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { useStock, useLoad } from "@/features/stock/shared";
import { CenterState, number } from "@/features/stock/center/common";
export function StockExpiring() {
  const { stock, unitId } = useStock();
  const data = useLoad(useCallback(() => stock.center({ unitId, periodDays: "90" }), [stock, unitId]));
  const bands = new Set(["d0_7", "d8_15", "d16_30"]);
  const lots = data.data?.expiryBands.filter((b) => bands.has(b.band)).reduce((total, b) => total + b.lots, 0);
  return (
    <Card className="min-w-0 shadow-sm">
      <CardContent>
        <h2 className="text-xs font-medium text-muted-foreground">Lotes vencendo em 30 dias</h2>
        <CenterState state={data} layout="compact" />
        {data.data && (
          <Link
            className="mt-3 block rounded-lg focus-visible:outline-2 focus-visible:outline-ring"
            href={`/estoque/lotes?faixa=d0_7,d8_15,d16_30&unidade=${unitId}`}
          >
            <p className="text-2xl font-semibold tabular-nums">{number(data.data.kpis.quantity.expiringSoon)} doses</p>
            <p className="mt-1 text-sm text-muted-foreground">{number(lots ?? null)} lotes · Ver vencimentos</p>
          </Link>
        )}
      </CardContent>
    </Card>
  );
}
