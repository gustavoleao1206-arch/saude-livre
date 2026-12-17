"use client";
import { useCallback, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { StockPage, useStock, useSupplies, useLoad, allPages, Filter, dateLabel, SupplyBadge } from "../shared";
import { ResourceState, ScrollTable, number } from "@/features/purchases/quotes/common";
import { formatMoney } from "@/features/purchases/money";

export function TransferSuggestionsPage() {
  return (
    <StockPage title="Sugestões de transferência">
      <TransferSuggestions />
    </StockPage>
  );
}
function TransferSuggestions() {
  const { stock, unitId, session } = useStock();
  const { catalog } = useSupplies();
  const search = useSearchParams();
  const [horizon, setHorizon] = useState(
    () => search.get("horizonDays") ?? String(C.STOCK_PLANNING_RULES.defaultHorizonDays),
  );
  const [vaccine, setVaccine] = useState(() => search.get("vaccineId") ?? "");
  const [destination, setDestination] = useState(() => search.get("toUnitId") ?? "");
  const vaccines = useLoad(useCallback(() => allPages((cursor) => catalog.listVaccines({ cursor })), [catalog]));
  const query = C.StockTransferSuggestionQuerySchema.safeParse({
    horizonDays: horizon,
    vaccineId: vaccine || undefined,
    toUnitId: destination || undefined,
  });
  const state = useLoad(
    useCallback(() => {
      const q = C.StockTransferSuggestionQuerySchema.safeParse({
        horizonDays: horizon,
        vaccineId: vaccine || undefined,
        toUnitId: destination || undefined,
      });
      return q.success ? stock.transferSuggestions(q.data) : Promise.resolve(null);
    }, [stock, horizon, vaccine, destination]),
  );
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        <Filter label="Horizonte (dias)" type="number" value={horizon} onChange={setHorizon} />
        <Filter
          label="Vacina"
          value={vaccine}
          onChange={setVaccine}
          options={{ "": "Todas", ...Object.fromEntries((vaccines.data ?? []).map((v) => [v.id, v.name])) }}
        />
        <Filter
          label="Unidade de destino"
          value={destination}
          onChange={setDestination}
          options={{ "": "Todas", ...Object.fromEntries(session.units.map((u) => [u.id, u.name])) }}
        />
      </div>
      {!query.success && <p role="alert">{query.error.issues.map((i) => i.message).join(". ")}</p>}
      <ResourceState state={vaccines} />
      <ResourceState state={state} />
      <p>As ações só preenchem os formulários de pedido ou envio. Confira as doses e confirme no formulário.</p>
      {state.data && !state.loading && !state.error && (
        <>
          {!state.data.crossEntityEnabled && state.data.skippedCrossEntity > 0 && (
            <p>
              {number(state.data.skippedCrossEntity)} pares de unidades de CNPJs diferentes ficaram de fora (a
              transferência entre CNPJs está desligada)
            </p>
          )}
          {!state.data.items.length && (
            <p>
              Nenhuma transferência sugerida para {number(state.data.horizonDays)} dias. Confira a demanda, as unidades
              disponíveis e a validade dos lotes antes de decidir pela compra.
            </p>
          )}
          {state.data.items.map((s) => (
            <TransferSuggestion
              key={`${s.vaccineId}:${s.from.unitId}:${s.to.unitId}`}
              suggestion={s}
              financial={state.data!.financial}
              unitId={unitId}
            />
          ))}
        </>
      )}
    </>
  );
}
export function transferSuggestionHref(s: C.StockTransferSuggestion, request: boolean) {
  const products = new Map<string, number>();
  for (const lot of s.lots) products.set(lot.productId, (products.get(lot.productId) ?? 0) + lot.doses);
  const params = new URLSearchParams(
    request
      ? { de: s.from.unitId, itens: [...products].map(([id, doses]) => `${id}:${doses}`).join(",") }
      : { para: s.to.unitId, lotes: s.lots.map((l) => `${l.lotId}:${l.doses}`).join(",") },
  );
  return `/estoque/transferencias/${request ? "pedir" : "enviar"}?${params.toString()}`;
}
export function TransferSuggestion({
  suggestion: s,
  financial,
  unitId,
}: {
  suggestion: C.StockTransferSuggestion;
  financial: boolean;
  unitId: string;
}) {
  return (
    <article className="surface min-w-0 space-y-4 p-4">
      <h2 className="text-lg font-semibold">
        {s.from.unitName} → {s.to.unitName} · {s.vaccineName}
      </h2>
      <p className="text-lg font-semibold">{number(s.doses)} doses</p>
      <div className="flex flex-wrap gap-2">
        {s.reasons.map((r) => (
          <SupplyBadge key={r}>{C.STOCK_TRANSFER_REASON_LABELS[r]}</SupplyBadge>
        ))}
      </div>
      {s.crossEntity && <p>CNPJs diferentes: pede a NF-e da origem e gera o repasse entre as empresas</p>}
      <div className="grid gap-4 md:grid-cols-2">
        {([s.from, s.to] as const).map((side, index) => (
          <section key={side.unitId} className="rounded-lg border p-3">
            <h3 className="font-semibold">
              {index === 0 ? "Origem" : "Destino"}: {side.unitName}
            </h3>
            <p>
              Usáveis: {number(side.usable)} · demanda: {number(side.demand)} · mínimo: {number(side.minimum)}
            </p>
            <p>
              Saída média: {number(side.dailyAverage)} por dia · ruptura: {dateLabel(side.ruptureOn)}
            </p>
            {index === 0 ? (
              <p>
                Sobra: {number(s.from.surplus)} · doses em risco: {number(s.from.atRisk)}
              </p>
            ) : (
              <p>
                Falta: {number(s.to.shortage)} · a caminho: {number(s.to.incoming)} · pedidos: {number(s.to.onOrder)}{" "}
                (não são estoque físico)
              </p>
            )}
          </section>
        ))}
      </div>
      <ScrollTable
        caption="Lotes sugeridos em ordem de validade (FEFO)"
        headings={["Lote e apresentação", "Validade", "Dias até vencer", "Doses", "Venceriam na origem"]}
      >
        <tbody>
          {s.lots.map((l) => (
            <tr key={l.lotId}>
              <th scope="row">
                {l.lotNumber} · {l.tradeName}
              </th>
              <td>{dateLabel(l.expiresOn)}</td>
              <td>{number(l.daysToExpiry)}</td>
              <td>{number(l.doses)}</td>
              <td>{number(l.atRiskAtOrigin)}</td>
            </tr>
          ))}
        </tbody>
      </ScrollTable>
      {financial && s.avoidedPurchase !== null && <p>Compra evitada (estimativa): {formatMoney(s.avoidedPurchase)}</p>}
      <div className="flex flex-wrap gap-3">
        {s.canRequest && <TransferAction s={s} unitId={unitId} request />}
        {s.canDispatch && <TransferAction s={s} unitId={unitId} />}
      </div>
    </article>
  );
}
function TransferAction({
  s,
  unitId,
  request = false,
}: {
  s: C.StockTransferSuggestion;
  unitId: string;
  request?: boolean;
}) {
  const side = request ? s.to : s.from;
  const label = request ? "Pedir estas doses" : "Enviar estes lotes";
  return unitId === side.unitId ? (
    <Button className="h-auto min-h-11 max-w-full whitespace-normal" variant="outline" asChild>
      <Link href={transferSuggestionHref(s, request)}>{label}</Link>
    </Button>
  ) : (
    <div>
      <Button className="h-auto min-h-11 max-w-full whitespace-normal" disabled variant="outline">
        {label}
      </Button>
      <p className="text-sm">
        Troque a unidade ativa para {side.unitName} para {request ? "pedir" : "enviar"}
      </p>
    </div>
  );
}
