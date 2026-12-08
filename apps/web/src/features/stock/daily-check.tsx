"use client";
import { useState } from "react";
import type * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Field, Notice, SupplyBadge, dateLabel } from "./shared";

export function DailyCheck({
  lots,
  dayLots,
  openVials,
  scannedLot,
}: {
  lots: C.StockLotRef[];
  dayLots: string[];
  openVials: C.StockOpenVial[];
  scannedLot?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [previousScan, setPreviousScan] = useState(scannedLot);
  if (previousScan !== scannedLot) {
    setPreviousScan(scannedLot);
    if (scannedLot && !dayLots.includes(scannedLot)) setExpanded(true);
  }
  const card = (lot: C.StockLotRef, index: number, daily: boolean) => (
    <div
      key={lot.id}
      data-count-lot={lot.id}
      className={`min-w-0 space-y-3 rounded-lg border p-4 [overflow-wrap:anywhere] ${scannedLot === lot.id ? "ring-2 ring-primary bg-secondary" : ""}`}
    >
      <p>
        {lot.product.vaccineName} · {dateLabel(lot.expiresOn)}
      </p>
      {daily && (
        <SupplyBadge>
          {openVials.some((vial) => vial.lot.id === lot.id) ? "Frasco aberto" : "Movimentou hoje"}
        </SupplyBadge>
      )}
      <Field
        name={`existing.${index}.countedDoses`}
        label={`Lote ${lot.lotNumber} — ${lot.product.vaccineName} ${lot.product.tradeName} — doses contadas`}
        type="number"
      />
    </div>
  );
  return (
    <div className="min-w-0 space-y-6">
      <section aria-labelledby="daily-lots-title" className="space-y-4">
        <h3 id="daily-lots-title" className="font-semibold">
          Lotes do dia
        </h3>
        <Notice>Conte todos os lotes do dia</Notice>
        {!dayLots.length && <p>Nenhum lote do dia para contar.</p>}
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          {lots.map((lot, index) => (dayLots.includes(lot.id) ? card(lot, index, true) : null))}
        </div>
      </section>
      <section aria-labelledby="other-lots-title" className="space-y-4">
        <h3 id="other-lots-title">
          <Button
            type="button"
            variant="outline"
            className="max-w-full whitespace-normal"
            aria-expanded={expanded}
            aria-controls="other-lots"
            onClick={() => setExpanded((value) => !value)}
          >
            Outros lotes (opcional)
          </Button>
        </h3>
        <div id="other-lots" hidden={!expanded}>
          {!lots.some((lot) => !dayLots.includes(lot.id)) && <p>Nenhum outro lote com saldo.</p>}
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            {lots.map((lot, index) => (!dayLots.includes(lot.id) ? card(lot, index, false) : null))}
          </div>
        </div>
      </section>
    </div>
  );
}
