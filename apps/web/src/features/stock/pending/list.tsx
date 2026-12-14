"use client";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { unitsWithPermission } from "@/lib/session/unit-permissions";
import { StockPage, useStock, useSupplies, useLoad, allPages, Filter, optionsFor, Table, Stamp } from "../shared";
import { PendingLoadState } from "./states";
import { useStockLocation, validId } from "../center/url";
import { integer, PendingBadges, PendingCost, PendingIdentity, pendingHref } from "./common";
export function PendingItemsPage() {
  return (
    <StockPage title="Cadastro pendente">
      <PendingItems />
    </StockPage>
  );
}
function PendingItems() {
  const { unitId: activeUnitId, session } = useStock();
  const { catalog } = useSupplies();
  const url = useStockLocation();
  const readableUnits = unitsWithPermission(session, "stock.read");
  const requestedUnit = validId(url.params.get("unidade"));
  const unitId =
    url.params.get("unidade") === "0"
      ? undefined
      : (readableUnits.find((u) => u.id === requestedUnit)?.id ?? activeUnitId);
  const vaccineId = validId(url.params.get("vacina"));
  const status = url.params.get("situacao") === "completed" ? "completed" : "open";
  const vaccines = useLoad(useCallback(() => allPages((cursor) => catalog.listVaccines({ cursor })), [catalog]));
  return (
    <>
      <p>
        Doses do saldo inicial que ainda não têm a apresentação, o lote ou a validade. Elas contam no estoque físico,
        mas não podem ser reservadas, aplicadas, vendidas nem transferidas, e nada vai para a RNDS até completar.
      </p>
      <div className="grid gap-3 md:grid-cols-3">
        <Filter
          label="Unidade"
          value={unitId ?? "0"}
          onChange={(v) => url.update({ unidade: v })}
          options={{ "0": "Todas as unidades", ...optionsFor(readableUnits) }}
        />
        <Filter
          label="Vacina"
          value={vaccineId ?? ""}
          onChange={(v) => url.update({ vacina: v || undefined })}
          options={{ "": "Todas as vacinas", ...optionsFor(vaccines.data ?? []) }}
        />
        <Filter
          label="Situação"
          value={status}
          onChange={(v) => url.update({ situacao: v })}
          options={{ open: "Pendentes", completed: "Completados" }}
        />
      </div>
      <PendingLoadState state={vaccines} />
      <PendingQuery key={`${unitId}:${vaccineId}:${status}`} unitId={unitId} vaccineId={vaccineId} status={status} />
    </>
  );
}
function PendingQuery({ unitId, vaccineId, status }: C.StockPendingItemListQuery) {
  const { stock } = useStock();
  const loader = useCallback(
    (cursor?: string) => stock.pendingItems({ unitId, vaccineId, status, cursor }),
    [stock, unitId, vaccineId, status],
  );
  const first = useLoad(loader);
  return (
    <>
      <PendingLoadState state={first} />
      {first.data && <PendingResults first={first.data} loader={loader} />}
    </>
  );
}
function PendingResults({
  first,
  loader,
}: {
  first: C.StockPendingItemPage;
  loader: (cursor?: string) => Promise<C.StockPendingItemPage>;
}) {
  const [pages, setPages] = useState<C.StockPendingItemPage[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const latch = useRef(false);
  const last = pages.at(-1) ?? first;
  const items = [...new Map([first, ...pages].flatMap((p) => p.items).map((i) => [i.id, i])).values()];
  async function more() {
    if (!last.nextCursor || latch.current) return;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const page = await loader(last.nextCursor);
      setPages((previous) => [...previous, page]);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
      latch.current = false;
    }
  }
  return (
    <section className="min-w-0 space-y-4" aria-label="Cadastros pendentes">
      <p role="status" className="font-semibold">
        {integer(last.totalDosesRemaining)} doses pendentes
      </p>
      {!items.length && <p>Nenhum cadastro pendente.</p>}
      <div className="space-y-3 md:hidden">
        {items.map((item) => (
          <article key={item.id} className="surface min-w-0 space-y-3 break-words p-4">
            <h2 className="font-semibold">
              <Link className="underline" href={pendingHref(item.id)}>
                {item.vaccine.name} · {item.sourceDescription}
              </Link>
            </h2>
            <PendingIdentity item={item} />
            <p>Unidade: {item.unitName}</p>
            <PendingBadges item={item} />
            <p>
              Doses restantes de iniciais: {integer(item.dosesRemaining)} de {integer(item.dosesInitial)}
            </p>
            <p>
              Custo por dose: <PendingCost item={item} />
            </p>
            <p>
              Registrado em: <Stamp value={item.registered} />
            </p>
          </article>
        ))}
      </div>
      {!!items.length && (
        <div className="hidden min-w-0 md:block">
          <Table
            caption="Cadastros pendentes do saldo inicial"
            labels={[
              "Vacina e descrição na planilha",
              "Unidade",
              "Situação",
              "Doses restantes de iniciais",
              "Custo por dose",
              "Registrado em",
            ]}
          >
            {items.map((item) => (
              <tr key={item.id}>
                <td className="min-w-52 max-w-80 break-words">
                  <Link className="font-semibold underline" href={pendingHref(item.id)}>
                    {item.vaccine.name} · {item.sourceDescription}
                  </Link>
                  <PendingIdentity item={item} />
                </td>
                <td>{item.unitName}</td>
                <td>
                  <PendingBadges item={item} />
                </td>
                <td>
                  {integer(item.dosesRemaining)} de {integer(item.dosesInitial)}
                </td>
                <td>
                  <PendingCost item={item} />
                </td>
                <td>
                  <Stamp value={item.registered} />
                </td>
              </tr>
            ))}
          </Table>
        </div>
      )}
      <PendingLoadState state={{ loading: busy, error, reload: () => void more() }} />
      {last.nextCursor && !error && (
        <Button variant="outline" disabled={busy} onClick={() => void more()}>
          Carregar mais
        </Button>
      )}
    </section>
  );
}
