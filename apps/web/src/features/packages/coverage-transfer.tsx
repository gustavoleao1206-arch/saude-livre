"use client";
import { useCallback } from "react";
import Link from "next/link";
import { ArrowLeftRight } from "lucide-react";
import type { PackageCoverage, StockTransferSuggestionList } from "@sl/contracts";
import { useStock, useLoad } from "@/features/stock/shared";
import { Button } from "@/components/ui/button";

type Unit = PackageCoverage["units"][number];

/** Só considera os lotes e os excedentes que o planejamento de estoque liberou para este destino.
 * Não abate a sugestão da falta e nunca reutiliza a mesma dose em várias datas. */
export function possibleTransfers(result: StockTransferSuggestionList, vaccineId: string, unit: Unit) {
  const offers = result.items
    .filter(
      (o) =>
        o.vaccineId === vaccineId &&
        o.to.unitId === unit.unitId &&
        o.from.unitId !== unit.unitId &&
        (!o.crossEntity || result.crossEntityEnabled) &&
        (o.canRequest || o.canDispatch),
    )
    .map((o) => ({ ...o, remaining: Math.min(o.from.surplus, o.doses), matched: 0 }));
  const lots = offers
    .flatMap((o) => o.lots.map((l) => ({ offer: o, left: l.doses, expiresOn: l.expiresOn })))
    .sort((a, b) => a.expiresOn.localeCompare(b.expiresOn));
  let index = 0;
  for (const day of unit.days) {
    if (day.date < result.today) continue;
    let needed = day.projectedMissing;
    while (needed > 0 && index < lots.length) {
      const lot = lots[index]!;
      if (lot.expiresOn < day.date) {
        index++;
        continue;
      }
      const used = Math.min(needed, lot.left, lot.offer.remaining);
      needed -= used;
      lot.left -= used;
      lot.offer.remaining -= used;
      lot.offer.matched += used;
      if (lot.left === 0 || lot.offer.remaining === 0) index++;
    }
  }
  return offers
    .filter((o) => o.matched > 0)
    .map((o) => ({ unitId: o.from.unitId, name: o.from.unitName, doses: o.matched }));
}

export function CoverageTransfer({
  unit,
  vaccineId,
  horizonDays,
}: {
  unit: Unit;
  vaccineId: string;
  horizonDays: number;
}) {
  const { stock } = useStock();
  const state = useLoad(
    useCallback(
      () => stock.transferSuggestions({ vaccineId, toUnitId: unit.unitId, horizonDays }),
      [stock, vaccineId, unit.unitId, horizonDays],
    ),
  );
  if (state.error)
    return (
      <div className="text-sm" role="status">
        Não foi possível conferir os excedentes.{" "}
        <Button variant="link" onClick={state.reload}>
          Tentar novamente
        </Button>
      </div>
    );
  if (!state.data || state.loading)
    return (
      <p role="status" className="text-sm">
        Conferindo excedentes da rede…
      </p>
    );
  const suggestions = possibleTransfers(state.data, vaccineId, unit);
  if (!suggestions.length) return null;
  const params = new URLSearchParams({ vaccineId, toUnitId: unit.unitId, horizonDays: String(horizonDays) });
  return (
    <aside className="space-y-1 rounded-lg bg-muted p-3 text-sm">
      <p className="flex items-center gap-2 font-semibold">
        <ArrowLeftRight aria-hidden="true" className="size-4" />
        Excedente para revisão
      </p>
      {suggestions.map((s) => (
        <p key={s.unitId}>
          {s.name} · até {s.doses} {s.doses === 1 ? "dose" : "doses"}
        </p>
      ))}
      <p>Confira o transporte e a chegada antes da aplicação. A sugestão não altera os saldos.</p>
      <Link
        prefetch={false}
        className="inline-flex min-h-10 items-center font-medium text-link underline"
        href={`/estoque/transferencias/sugestoes?${params}`}
      >
        Revisar no estoque
      </Link>
    </aside>
  );
}
