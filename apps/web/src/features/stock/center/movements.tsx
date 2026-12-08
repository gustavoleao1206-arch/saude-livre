"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import {
  useStock,
  useLoad,
  allPages,
  useCursor,
  Section,
  LoadState,
  Filter,
  ListState,
  Table,
  Stamp,
  doseLabel,
} from "../shared";
export function Movements({ initialLot }: { initialLot: string }) {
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
