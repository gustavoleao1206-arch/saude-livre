"use client";
import Link from "next/link";
import { ArrowRight, ListFilter, SearchCheck, X } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { unitsWithPermission } from "@/lib/session/unit-permissions";
import { StockPage, useStock, useSupplies, useLoad, allPages, Filter, optionsFor, Table, Stamp } from "../shared";
import { PendingLoadState } from "./states";
import { useStockLocation, validId } from "../center/url";
import { originFilters, integer, PendingBadges, PendingCost, PendingIdentity, pendingHref } from "./common";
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
  const costUnits = new Set(unitsWithPermission(session, "stock.costs.read").map((u) => u.id));
  const canFilterCost = unitId ? costUnits.has(unitId) : readableUnits.every((u) => costUnits.has(u.id));
  const withoutCost = canFilterCost && url.params.get("semCusto") === "1" ? "true" : undefined;
  const wizard = url.params.get("regularizar") === "1" && status === "open";
  const vaccines = useLoad(useCallback(() => allPages((cursor) => catalog.listVaccines({ cursor })), [catalog]));
  return (
    <>
      <section className="surface min-w-0 space-y-4 p-4 sm:p-5" aria-label="Seleção de origem">
        <div className="flex items-start gap-3">
          <span className="rounded-xl bg-secondary p-2.5 text-secondary-foreground">
            <SearchCheck className="size-5" aria-hidden="true" />
          </span>
          <div className="space-y-1">
            <h2 className="font-semibold">
              {wizard ? "Escolha a origem para regularizar" : "Origens do saldo inicial"}
            </h2>
            <p className="max-w-3xl text-sm text-muted-foreground">
              Estas doses já integram o físico. Até a regularização, ficam fora das reservas, aplicações, vendas,
              transferências e do envio à RNDS.
            </p>
          </div>
        </div>
        <div className="grid min-w-0 gap-3 md:grid-cols-3 [&>*]:min-w-0">
          <Filter
            label="Unidade"
            value={unitId ?? "0"}
            onChange={(v) =>
              url.update({
                unidade: v,
                semCusto:
                  (v === "0" ? readableUnits.every((u) => costUnits.has(u.id)) : costUnits.has(v)) && withoutCost
                    ? "1"
                    : undefined,
              })
            }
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
        <div className="flex flex-wrap gap-2">
          {canFilterCost && (
            <Button
              variant={withoutCost ? "secondary" : "outline"}
              size="sm"
              aria-pressed={!!withoutCost}
              onClick={() => url.update({ semCusto: withoutCost ? undefined : "1" })}
            >
              <ListFilter aria-hidden="true" />
              Sem custo informado{withoutCost && <X aria-hidden="true" />}
            </Button>
          )}
          {(unitId !== activeUnitId || vaccineId || status !== "open" || withoutCost) && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                url.update({ unidade: undefined, vacina: undefined, situacao: undefined, semCusto: undefined })
              }
            >
              Limpar filtros
            </Button>
          )}
        </div>
      </section>
      <PendingLoadState state={vaccines} />
      <PendingQuery
        key={`${unitId}:${vaccineId}:${status}:${withoutCost}`}
        unitId={unitId}
        vaccineId={vaccineId}
        status={status}
        withoutCost={withoutCost}
      />
    </>
  );
}
function PendingQuery({ unitId, vaccineId, status, withoutCost }: C.StockPendingItemListQuery) {
  const { stock } = useStock();
  const loader = useCallback(
    (cursor?: string) => stock.pendingItems({ unitId, vaccineId, status, withoutCost, cursor }),
    [stock, unitId, vaccineId, status, withoutCost],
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
  const { session } = useStock();
  const receive = new Set(unitsWithPermission(session, "stock.receive").map((u) => u.id));
  const { params } = useStockLocation();
  const filters = originFilters(params);
  const href = (item: C.StockPendingItem) => pendingHref(item.id) + filters;
  const action = (item: C.StockPendingItem) =>
    item.status === "open" && !item.pendingRequestId && receive.has(item.unitId) ? (
      <Button asChild size="sm" variant="outline">
        <Link href={href(item)}>
          Regularizar
          <ArrowRight aria-hidden="true" />
        </Link>
      </Button>
    ) : (
      <Link className="text-sm font-medium text-link hover:underline" href={href(item)}>
        Ver histórico
      </Link>
    );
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
        {last.totalDosesRemaining === 1 ? "1 dose pendente" : `${integer(last.totalDosesRemaining)} doses pendentes`}
      </p>
      {!items.length && <p>Nenhum cadastro pendente.</p>}
      <div className="grid min-w-0 gap-3 md:grid-cols-2 xl:hidden">
        {items.map((item) => (
          <article key={item.id} className="surface min-w-0 space-y-3 break-words p-4 text-sm">
            <h2 className="font-semibold">
              <Link className="underline" href={href(item)}>
                {item.vaccine.name} · {item.sourceDescription}
              </Link>
            </h2>
            <PendingIdentity item={item} showDescription={false} />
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
            {action(item)}
          </article>
        ))}
      </div>
      {!!items.length && (
        <div className="surface hidden min-w-0 p-2 xl:block">
          <Table
            caption="Cadastros pendentes do saldo inicial"
            labels={[
              "Vacina e descrição na planilha",
              "Unidade",
              "Situação",
              "Doses restantes de iniciais",
              "Custo por dose",
              "Registrado em",
              "Ação",
            ]}
          >
            {items.map((item) => (
              <tr key={item.id}>
                <td className="min-w-52 max-w-80 break-words">
                  <Link className="font-semibold underline" href={href(item)}>
                    {item.vaccine.name} · {item.sourceDescription}
                  </Link>
                  <PendingIdentity item={item} showDescription={false} />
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
                <td>{action(item)}</td>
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
