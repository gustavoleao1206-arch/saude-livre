"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { OpenVials } from "./open-vials";
import { LotActions } from "./lot-actions";
import {
  StockPage,
  useStock,
  useLoad,
  LoadState,
  Section,
  Table,
  Filter,
  SupplyBadge,
  dateLabel,
  doseLabel,
  Stamp,
  useCursor,
  ListState,
  useSupplies,
  allPages,
  optionsFor,
} from "./shared";
export function OverviewPage({ lotId = "" }: { lotId?: string }) {
  return (
    <StockPage title="Estoque de vacinas">
      <Overview lotId={lotId} />
    </StockPage>
  );
}
function Overview({ lotId }: { lotId: string }) {
  const { stock, unitId, session } = useStock(),
    { catalog } = useSupplies();
  const [vaccineId, setVaccine] = useState(""),
    [productId, setProduct] = useState(""),
    [days, setDays] = useState(""),
    [empty, setEmpty] = useState(false),
    [vialRevision, setVialRevision] = useState(0);
  const data = useLoad(
    useCallback(
      async () => ({
        summary: await stock.summary({ unitId }),
        alerts: await stock.alerts({ unitId }),
        network: session.networkPermissions.includes("stock.read") ? await stock.networkSummary() : null,
      }),
      [stock, unitId, session.networkPermissions],
    ),
  );
  const catalogData = useLoad(
    useCallback(
      async () => ({
        vaccines: await allPages((cursor) => catalog.listVaccines({ cursor })),
        products: await allPages((cursor) => catalog.listProducts({ cursor })),
      }),
      [catalog],
    ),
  );
  const rows = useCursor(
    useCallback(
      async (cursor?: string) => {
        const p = await stock.balances({
          unitId,
          vaccineId: vaccineId || undefined,
          productId: productId || undefined,
          expiringWithinDays: days ? Number(days) : undefined,
          includeEmpty: empty ? "true" : "false",
          cursor,
        });
        return { ...p, items: p.items.map((b) => ({ ...b, id: b.lot.id })) };
      },
      [stock, unitId, vaccineId, productId, days, empty],
    ),
  );
  return (
    <>
      <LoadState state={data} />
      <Section title="Por vacina">
        <Table
          caption="Resumo por vacina"
          labels={[
            "Vacina",
            "Físico",
            "Reservado",
            "Bloqueado",
            "Disponível",
            "Mínimo",
            "Próximo FEFO / validade",
            "Vencidas com saldo",
          ]}
        >
          {data.data?.summary.items.map((v) => (
            <tr key={v.vaccineId}>
              <td>{v.vaccineName}</td>
              <td>{doseLabel(v.onHand)}</td>
              <td>{doseLabel(v.reserved)}</td>
              <td>{doseLabel(v.blocked)}</td>
              <td>{doseLabel(v.available)}</td>
              <td>
                {v.minimumDoses === null ? "Sem mínimo" : doseLabel(v.minimumDoses)}
                {v.belowMinimum && <SupplyBadge warning>Abaixo do mínimo</SupplyBadge>}
              </td>
              <td>
                {v.nextFefoLot?.lotNumber ?? "Sem lote elegível"}
                <br />
                {dateLabel(v.nearestExpiry)}
              </td>
              <td>{doseLabel(v.expiredWithBalance)}</td>
            </tr>
          ))}
        </Table>
      </Section>
      <Section title="Por lote · ordem FEFO">
        <LoadState state={catalogData} />
        <div className="grid gap-3 sm:grid-cols-3">
          <Filter
            label="Vacina"
            value={vaccineId}
            onChange={setVaccine}
            options={{ "": "Todas", ...optionsFor(catalogData.data?.vaccines ?? []) }}
          />
          <Filter
            label="Apresentação"
            value={productId}
            onChange={setProduct}
            options={{ "": "Todas", ...optionsFor(catalogData.data?.products ?? []) }}
          />
          <Filter
            label="Vence em até"
            value={days}
            onChange={setDays}
            options={{ "": "Qualquer prazo", "30": "30 dias", "60": "60 dias", "90": "90 dias" }}
          />
        </div>
        <label className="flex gap-2 text-sm">
          <input type="checkbox" checked={empty} onChange={(e) => setEmpty(e.target.checked)} />
          Incluir zerados
        </label>
        <ListState list={rows} />
        <div className="grid gap-4 lg:grid-cols-2">
          {rows.items.map((b) => (
            <article id={b.lot.id} className="rounded-lg border p-4 space-y-3" key={b.id}>
              <h3 className="font-semibold">
                {b.lot.product.vaccineName} · {b.lot.lotNumber}
              </h3>
              <p className="text-sm">
                {b.lot.product.tradeName} · Validade {dateLabel(b.lot.expiresOn)}
              </p>
              <div className="flex flex-wrap gap-2">
                {b.expired ? (
                  <SupplyBadge warning>Vencido</SupplyBadge>
                ) : (
                  <SupplyBadge>{b.daysToExpiry} dias para vencer</SupplyBadge>
                )}
                {b.recallActive && <SupplyBadge warning>Em recolhimento</SupplyBadge>}
              </div>
              <dl className="grid grid-cols-2 gap-2 text-sm">
                {(
                  [
                    ["Físico", b.onHand],
                    ["Reservado", b.reserved],
                    ["Bloqueado", b.blocked],
                    ["Disponível", b.available],
                  ] as const
                ).map(([label, n]) => (
                  <div key={label}>
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="font-semibold">{doseLabel(n)}</dd>
                  </div>
                ))}
              </dl>
              <LotActions
                balance={b}
                onDone={() => {
                  rows.reload();
                  data.reload();
                  setVialRevision((value) => value + 1);
                }}
              />
            </article>
          ))}
        </div>
      </Section>
      {data.data?.network && (
        <Section title="Visão da rede">
          <Table caption="Saldos por unidade" labels={["Vacina", "Unidade", "Físico", "Bloqueado", "Disponível"]}>
            {data.data.network.items.flatMap((v) =>
              v.units.map((u) => (
                <tr key={`${v.vaccineId}:${u.unitId}`}>
                  <td>{v.vaccineName}</td>
                  <td>
                    {u.unitName}
                    {u.belowMinimum && <SupplyBadge warning>Abaixo do mínimo</SupplyBadge>}
                  </td>
                  <td>{doseLabel(u.onHand)}</td>
                  <td>{doseLabel(u.blocked)}</td>
                  <td>{doseLabel(u.available)}</td>
                </tr>
              )),
            )}
          </Table>
        </Section>
      )}
      <OpenVials
        key={`${unitId}:${vialRevision}`}
        onDone={() => {
          rows.reload();
          data.reload();
        }}
      />
      <Section title="Alertas">
        <ul className="space-y-3">
          {data.data?.alerts.items.map((a, i) => (
            <li key={`${a.kind}:${a.entityId}:${i}`} className="flex flex-wrap gap-2">
              <SupplyBadge warning={a.severity !== "info"}>
                {{ critical: "Crítico", warning: "Atenção", info: "Informação" }[a.severity]}
              </SupplyBadge>
              <Link className="underline" href={alertHref(a)}>
                {a.message}
                {a.dueOn ? ` · ${dateLabel(a.dueOn)}` : ""}
              </Link>
            </li>
          ))}
        </ul>
        {data.data && !data.data.alerts.items.length && <p>Nenhum alerta nesta unidade.</p>}
      </Section>
      <Movements key={lotId} initialLot={lotId} />
    </>
  );
}
export function alertHref(a: C.StockAlert) {
  if (a.entityType === "unit") return "/estoque/inventarios";
  if (a.entityType === "stock_open_vial") return "/estoque#frascos-abertos";
  const base = {
    lot: "/estoque",
    vaccine: "/estoque/minimos",
    recall: "/estoque/recolhimentos",
    supplier: "/fornecedores",
    cold_equipment: "/estoque/cadeia-de-frio",
    purchase_order: "/compras",
    receipt: "/estoque/recebimentos",
    stock_transfer: "/estoque/transferencias",
    stock_inventory: "/estoque/inventarios",
    stock_request: "/estoque/aprovacoes",
    balance: "/estoque",
  }[a.entityType];
  return ["supplier", "cold_equipment", "purchase_order", "receipt", "stock_transfer", "stock_inventory"].includes(
    a.entityType,
  )
    ? `${base}/${a.entityId}`
    : `${base}#${a.entityId}`;
}
function Movements({ initialLot }: { initialLot: string }) {
  const { stock, unitId } = useStock();
  const [lotId, setLot] = useState(initialLot),
    [kind, setKind] = useState(""),
    [from, setFrom] = useState(""),
    [to, setTo] = useState("");
  const lots = useLoad(
    useCallback(
      () =>
        allPages(async (cursor) => {
          const p = await stock.balances({ unitId, includeEmpty: "true", cursor });
          return { ...p, items: p.items.map((b) => b.lot) };
        }),
      [stock, unitId],
    ),
  );
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        stock.movements({
          unitId,
          lotId: lotId || undefined,
          kind: (kind || undefined) as C.StockMovementKind | undefined,
          from: from || undefined,
          to: to || undefined,
          cursor,
        }),
      [stock, unitId, lotId, kind, from, to],
    ),
  );
  const signed = (n: number) => `${n > 0 ? "+" : ""}${doseLabel(n)}`;
  return (
    <div id="movimentos">
      <Section title="Livro-razão">
        <LoadState state={lots} />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Filter
            label="Lote"
            value={lotId}
            onChange={setLot}
            options={{
              "": "Todos",
              ...(lotId && !lots.data?.some((l) => l.id === lotId)
                ? { [lotId]: lots.loading ? "Carregando lote…" : "Lote não encontrado" }
                : {}),
              ...Object.fromEntries((lots.data ?? []).map((l) => [l.id, `${l.lotNumber} · ${l.product.vaccineName}`])),
            }}
          />
          <Filter
            label="Tipo de movimento"
            value={kind}
            onChange={setKind}
            options={{ "": "Todos", ...C.STOCK_MOVEMENT_KIND_LABELS }}
          />
          <Filter label="De" type="date" value={from} onChange={setFrom} />
          <Filter label="Até" type="date" value={to} onChange={setTo} />
        </div>
        <ListState list={list} />
        <Table
          caption="Movimentos do estoque"
          labels={["Lote / tipo", "Físico", "Reservado", "Bloqueado", "Quem e quando"]}
        >
          {list.items.map((m) => (
            <tr key={m.id}>
              <td>
                {m.lot.lotNumber}
                <br />
                {C.STOCK_MOVEMENT_KIND_LABELS[m.kind]}
              </td>
              <td>{signed(m.onHandDelta)}</td>
              <td>{signed(m.reservedDelta)}</td>
              <td>{signed(m.blockedDelta)}</td>
              <td>
                <Stamp value={m.recorded} />
              </td>
            </tr>
          ))}
        </Table>
      </Section>
    </div>
  );
}
