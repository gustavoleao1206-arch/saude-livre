"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import * as C from "@sl/contracts";
import { StockPage, Filter, allPages, useLoad } from "../shared";
import { CodeLookup } from "../scan/lookup";
import { LotActions } from "../lot-actions";
import { OpenVials } from "../open-vials";
import {
  CenterFilters,
  CenterState,
  EmptySelection,
  focusClass,
  money,
  count,
  useCenter,
  useAutoRefresh,
} from "./common";
import { toggleValue, validId } from "./url";
import { CatalogReturn, catalogArrival } from "@/features/catalog/workspace/arrival";
import { LotCard } from "./lot-card";
import { Movements } from "./movements";
export function StockLotsPage() {
  return (
    <StockPage title="Lotes e vencimentos">
      <StockLots />
    </StockPage>
  );
}
function StockLots() {
  const center = useCenter(false);
  const { stock, unitId, activeUnitId, periodDays, url, data, session, timezone } = center;
  const vaccineId = validId(url.params.get("vacina"));
  const bands = (url.params.get("faixa") ?? "")
    .split(",")
    .filter((b): b is C.StockExpiryBand => C.StockExpiryBandSchema.safeParse(b).success);
  const risk = url.params.get("risco") === "1";
  // (ADR-0060) A apresentação escolhida no catálogo.
  const productId = validId(url.params.get("apresentacao"));
  const lotId = validId(url.params.get("lote")) ?? "";
  const [revision, setRevision] = useState(0);
  const lots = useLoad(
    useCallback(() => stock.centerLots({ unitId, vaccineId, periodDays }), [stock, unitId, vaccineId, periodDays]),
  );
  const balances = useLoad(
    useCallback(
      () => allPages((cursor) => stock.balances({ unitId: activeUnitId, includeEmpty: "false", cursor })),
      [stock, activeUnitId],
    ),
  );
  const { reload: reloadData } = data;
  const { reload: reloadLots } = lots;
  const { reload: reloadBalances } = balances;
  useAutoRefresh(
    useCallback(() => {
      reloadData();
      reloadLots();
      reloadBalances();
    }, [reloadData, reloadLots, reloadBalances]),
  );
  const refresh = () => {
    lots.reload();
    balances.reload();
  };
  const done = () => {
    refresh();
    data.reload();
    setRevision((r) => r + 1);
  };
  const rows = (lots.data?.items ?? []).filter(
    (l) =>
      (!bands.length || bands.includes(l.band)) &&
      (!risk || l.riskDoses > 0) &&
      (!productId || l.lot.product.id === productId),
  );
  // Um mesmo lote pode existir em várias unidades: mantenha uma âncora canônica, sem IDs duplicados.
  const anchorUnits = new Map<string, string>();
  for (const item of rows)
    if (!anchorUnits.has(item.lot.id) || item.unitId === activeUnitId) anchorUnits.set(item.lot.id, item.unitId);
  const financial = !!data.data?.scope.financial && !!lots.data?.financial;
  const clear = () =>
    url.update({
      vacina: undefined,
      apresentacao: undefined,
      faixa: undefined,
      risco: undefined,
      unidade: activeUnitId,
      periodo: "90",
    });
  useEffect(() => {
    if (!lots.data) return;
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView?.({ block: "start" });
  }, [lots.data]);
  // A consulta de lotes tem a sua própria unidade na URL: aqui o atalho vale em qualquer uma delas.
  const arrival = catalogArrival(url.params, session) && {};
  return (
    <>
      <CatalogReturn arrival={arrival} />
      <CodeLookup key={activeUnitId} />
      <CenterFilters center={center} onRefresh={refresh}>
        <div className="grid items-end gap-4 sm:grid-cols-2">
          <Filter
            label="Vacina"
            value={vaccineId ?? ""}
            onChange={(v) => url.update({ vacina: v, apresentacao: undefined })}
            options={{
              "": "Todas as vacinas",
              ...Object.fromEntries((data.data?.rows ?? []).map((r) => [r.vaccineId, r.vaccineName])),
            }}
          />
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={risk}
              onChange={(e) => url.update({ risco: e.target.checked ? "1" : undefined })}
            />
            Só com risco de vencer
          </label>
        </div>
      </CenterFilters>
      {productId && (
        <p role="status" className="flex flex-wrap items-center gap-x-3 text-sm">
          Mostrando só os lotes da apresentação escolhida no catálogo. As faixas de validade abaixo somam todas.
          <button
            type="button"
            className={`min-h-9 font-medium text-link underline pointer-coarse:min-h-11 ${focusClass}`}
            onClick={() => url.update({ apresentacao: undefined })}
          >
            Mostrar todas as apresentações
          </button>
        </p>
      )}
      <CenterState state={data} />
      {data.data && (
        <section aria-label="Faixas de validade" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {data.data.expiryBands.map((b) => (
            <button
              key={b.band}
              aria-pressed={bands.includes(b.band)}
              onClick={() => url.update({ faixa: toggleValue(bands, b.band) })}
              className={`min-w-0 rounded-xl border p-4 text-left ${focusClass} ${bands.includes(b.band) ? "border-primary bg-secondary text-secondary-foreground ring-1 ring-primary" : "bg-card hover:bg-muted"}`}
            >
              <span className="block text-xs font-medium">{C.STOCK_EXPIRY_BAND_LABELS[b.band]}</span>
              <span className="mt-2 block text-xl font-semibold tabular-nums">{count(b.doses, "dose", "doses")}</span>
              <span className="block text-xs">{count(b.lots, "lote", "lotes")}</span>
              {data.data?.scope.financial && <span className="mt-1 block text-xs">{money(b.costValue)}</span>}
            </button>
          ))}
        </section>
      )}
      <section aria-labelledby="lots-title" className="space-y-4">
        <div>
          <h2 id="lots-title" className="text-lg font-semibold">
            Lotes por validade · FEFO
          </h2>
          <p className="text-sm text-muted-foreground">
            Use primeiro os lotes que vencem antes. Risco calculado pela saída média do período.
          </p>
        </div>
        <CenterState state={lots} />
        <CenterState state={balances} />
        {lots.data && !rows.length && <EmptySelection lots onClear={clear} />}
        <div className="grid min-w-0 gap-4 xl:grid-cols-2">
          {rows.map((item) => {
            const balance =
              item.unitId === activeUnitId ? balances.data?.find((b) => b.lot.id === item.lot.id) : undefined;
            return (
              <LotCard
                key={`${item.unitId}:${item.lot.id}`}
                item={item}
                anchor={anchorUnits.get(item.lot.id) === item.unitId ? item.lot.id : `${item.lot.id}-${item.unitId}`}
                financial={financial}
                timezone={session.units.find((u) => u.id === item.unitId)?.timezone ?? timezone}
              >
                <Link
                  className={`inline-flex min-h-11 items-center text-sm text-link underline ${focusClass}`}
                  href={`/estoque/lotes/${item.lot.id}/rastreio`}
                  aria-label={`Rastrear lote ${item.lot.lotNumber}`}
                >
                  Rastrear
                </Link>
                {balance && <LotActions balance={balance} onDone={done} />}
                {item.unitId !== activeUnitId && (
                  <p className="border-t pt-3 text-xs text-muted-foreground">
                    Para agir neste lote, troque para a unidade {item.unitName}.
                  </p>
                )}
              </LotCard>
            );
          })}
        </div>
      </section>
      <p className="text-sm text-muted-foreground">
        Frascos abertos e movimentações da unidade ativa: {session.units.find((u) => u.id === activeUnitId)?.name}.
      </p>
      <OpenVials
        key={`${activeUnitId}:${revision}`}
        onDone={() => {
          refresh();
          data.reload();
        }}
      />
      <Movements key={`${lotId}:${revision}`} initialLot={lotId} />
    </>
  );
}
