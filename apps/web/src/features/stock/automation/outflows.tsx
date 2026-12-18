"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { StockPage, Section, Filter, Notice, useLoad, dateTime } from "../shared";
import { AutomationFilters, AutomationState, useAutomationFilters, count, money } from "./common";
export function OutflowsPage() {
  return (
    <StockPage title="Saídas">
      <Outflows />
    </StockPage>
  );
}
function Outflows() {
  const filters = useAutomationFilters();
  const { stock, unitId, vaccineId, url, session, timezone } = filters;
  const from = url.params.get("de") || undefined,
    to = url.params.get("ate") || undefined;
  const parsed = C.StockOutflowClassSchema.safeParse(url.params.get("tipo"));
  const type = parsed.success ? parsed.data : undefined;
  const invalid =
    from && to && from > to
      ? "A data final deve ser igual ou posterior à inicial"
      : from && to && (Date.parse(to) - Date.parse(from)) / 86400000 + 1 > C.STOCK_OUTFLOW_MAX_DAYS
        ? `Selecione um período de até ${C.STOCK_OUTFLOW_MAX_DAYS} dias`
        : "";
  const loader = useCallback(
    () => (invalid ? Promise.resolve(null) : stock.outflows({ unitId, vaccineId, from, to, class: type })),
    [stock, unitId, vaccineId, from, to, type, invalid],
  );
  const state = useLoad(loader);
  const [extra, setExtra] = useState<{ loader: typeof loader; items: C.StockOutflow[]; cursor: string | null }>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<{ loader: typeof loader; cause: unknown }>();
  const current = useRef(loader),
    latch = useRef(false);
  useEffect(() => {
    current.current = loader;
  }, [loader]);
  useEffect(() => {
    if (state.data && (!from || !to)) url.update({ de: state.data.from, ate: state.data.to }, true);
  }, [state.data, from, to, url]);
  // Ao gravar o período padrão na URL, a consulta se repete com as mesmas datas: o resultado anterior continua na
  // tela (os mesmos filtros e o mesmo período), sem piscar os totais.
  const filterKey = `${unitId ?? ""}|${vaccineId ?? ""}|${type ?? ""}`;
  const [last, setLast] = useState<{ key: string; data: C.StockOutflowPage }>();
  if (state.data && (last?.data !== state.data || last.key !== filterKey))
    setLast({ key: filterKey, data: state.data });
  const kept =
    !state.data && !state.error && !invalid && last?.key === filterKey && last.data.from === from && last.data.to === to
      ? last.data
      : undefined;
  const r = state.data ?? kept;
  const appended = extra?.loader === loader ? extra : undefined;
  const items = [...(r?.items ?? []), ...(appended?.items ?? [])];
  const cursor = appended ? appended.cursor : r?.nextCursor;
  async function more() {
    if (!cursor || latch.current) return;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const page = await stock.outflows({ unitId, vaccineId, from, to, class: type, cursor });
      if (current.current === loader)
        setExtra({
          loader,
          items: [
            ...(appended?.items ?? []),
            ...page.items.filter((i) => !items.some((old) => old.movementId === i.movementId)),
          ],
          cursor: page.nextCursor,
        });
    } catch (e) {
      if (current.current === loader) setError({ loader, cause: e });
    } finally {
      latch.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <Section title="Filtros">
        <AutomationFilters filters={filters} />
        <div className="grid gap-4 sm:grid-cols-3">
          <Filter label="De" type="date" value={from ?? r?.from ?? ""} onChange={(v) => url.update({ de: v })} />
          <div>
            <Filter label="Até" type="date" value={to ?? r?.to ?? ""} onChange={(v) => url.update({ ate: v })} />
            {invalid && (
              <p role="alert" className="mt-2 text-sm text-danger">
                {invalid}
              </p>
            )}
          </div>
          <Filter
            label="Tipo"
            value={type ?? ""}
            options={{ "": "Todos os tipos", ...C.STOCK_OUTFLOW_CLASS_LABELS }}
            onChange={(v) => url.update({ tipo: v })}
          />
        </div>
      </Section>
      <AutomationState state={kept ? { ...state, loading: false } : state} />
      {r && !invalid && (
        <>
          <section aria-label="Totais por tipo" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {r.totals.map((t) => (
              <article key={t.class} className="surface min-w-0 space-y-2 p-4">
                <h2 className="font-semibold">{C.STOCK_OUTFLOW_CLASS_LABELS[t.class]}</h2>
                <p>
                  {count(t.doses, "dose", "doses")} · {count(t.movements, "lançamento", "lançamentos")}
                </p>
                {r.financial && (
                  <>
                    <p>{money(t.cost)}</p>
                    {t.dosesWithoutCost > 0 && (
                      <p className="text-sm">
                        {count(
                          t.dosesWithoutCost,
                          "dose sem custo gravado não entra",
                          "doses sem custo gravado não entram",
                        )}{" "}
                        no valor
                      </p>
                    )}
                  </>
                )}
              </article>
            ))}
          </section>
          <Notice>
            Estornos de aplicação: {count(r.applicationReversals.doses, "dose", "doses")} (o uso líquido é aplicações −
            estornos)
          </Notice>
          <Section title="Lançamentos de saída">
            {!items.length && <p>Nenhuma saída nesta seleção.</p>}
            <div className="grid gap-3 xl:grid-cols-2">
              {items.map((item) => (
                <article
                  key={item.movementId}
                  className="min-w-0 space-y-2 rounded-lg border p-4 [overflow-wrap:anywhere]"
                >
                  <p>
                    {dateTime(item.recordedAt, session.units.find((u) => u.id === item.unitId)?.timezone ?? timezone)} ·{" "}
                    {item.unitName}
                  </p>
                  <h3 className="font-semibold">
                    {C.STOCK_OUTFLOW_CLASS_LABELS[item.class]}
                    {item.lossReason ? ` · ${C.STOCK_LOSS_REASON_LABELS[item.lossReason]}` : ""}
                  </h3>
                  <p>
                    {item.lot.product.vaccineName} · Lote {item.lot.lotNumber}
                  </p>
                  <p>
                    {count(item.doses, "dose", "doses")} · {item.recordedBy?.name ?? "Não informado"}
                  </p>
                  <Source source={item.source} />
                  {r.financial && (
                    <p>
                      {item.unitCost === null ? (
                        "Sem custo gravado"
                      ) : (
                        <>
                          Custo por dose: {money(item.unitCost, true)} · Custo: {money(item.cost)}
                          {item.dosesWithoutCost > 0 &&
                            ` · ${count(item.dosesWithoutCost, "dose sem custo gravado", "doses sem custo gravado")}`}
                        </>
                      )}
                    </p>
                  )}
                </article>
              ))}
            </div>
            {error?.loader === loader && (
              <AutomationState state={{ loading: false, error: error.cause, reload: () => void more() }} />
            )}
            {cursor && (
              <Button type="button" variant="outline" loading={busy} onClick={() => void more()}>
                Carregar mais
              </Button>
            )}
          </Section>
        </>
      )}
    </>
  );
}
function Source({ source }: { source: C.StockOutflow["source"] }) {
  if (!source) return null;
  if (source.type === "application") return <p>Aplicação</p>;
  const links = {
    inventory: ["Inventário", `/estoque/inventarios/${source.id}`],
    receipt: ["Recebimento", `/estoque/recebimentos/${source.id}`],
    transfer: ["Transferência", `/estoque/transferencias/${source.id}`],
    request: ["Pedido", "/estoque/aprovacoes"],
  };
  const [label, href] = links[source.type];
  return (
    <Link className="inline-block py-2 underline" href={href!}>
      {label}
    </Link>
  );
}
