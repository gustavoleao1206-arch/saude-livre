"use client";
import { useCallback, useState } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { dateLabel, Filter, SupplyPage, useCursor } from "../shared";
import { ResourceState, ScrollTable, useQuotes, number } from "./common";
export function QuoteListPage() {
  return (
    <SupplyPage title="Cotações" permission="purchases.write">
      <QuoteList />
    </SupplyPage>
  );
}
function QuoteList() {
  const api = useQuotes();
  const session = useSession();
  const [status, setStatus] = useState("");
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        api.list({
          unitId: session.activeUnitId,
          status: (status as C.PurchaseQuoteStatus) || undefined,
          cursor,
          limit: 25,
        }),
      [api, session.activeUnitId, status],
    ),
  );
  return (
    <>
      <div className="flex flex-wrap gap-3">
        <Button className="h-auto min-h-11 max-w-full whitespace-normal" asChild>
          <Link href="/compras/cotacoes/nova">Nova cotação</Link>
        </Button>
        <Link className="text-link underline" href="/compras">
          Pedidos de compra
        </Link>
      </div>
      <Filter
        label="Situação"
        value={status}
        onChange={setStatus}
        options={{ "": "Todas", ...C.PURCHASE_QUOTE_STATUS_LABELS }}
      />
      <ResourceState state={{ loading: list.busy, error: list.error, reload: list.reload }} />
      <ScrollTable
        caption="Cotações da unidade"
        headings={["Número e título", "Unidade", "Situação", "Prazo de resposta", "Itens", "Fornecedores", "Respostas"]}
      >
        <tbody>
          {list.items.map((q) => (
            <tr key={q.id}>
              <th scope="row">
                <Link className="text-link underline" href={`/compras/cotacoes/${q.id}`}>
                  #{q.number} · {q.title ?? "Sem título"}
                </Link>
              </th>
              <td>{q.unitName}</td>
              <td>{C.PURCHASE_QUOTE_STATUS_LABELS[q.status]}</td>
              <td>{dateLabel(q.respondBy)}</td>
              <td>{number(q.itemCount)}</td>
              <td>{number(q.supplierCount)}</td>
              <td>
                {number(q.respondedCount)} de {number(q.supplierCount)} responderam
              </td>
            </tr>
          ))}
        </tbody>
      </ScrollTable>
      {!list.busy && !list.error && !list.items.length && <p>Nenhuma cotação encontrada.</p>}
      {list.next && (
        <Button
          className="h-auto min-h-11 max-w-full whitespace-normal"
          variant="outline"
          loading={list.busy}
          onClick={list.more}
        >
          Carregar mais
        </Button>
      )}
    </>
  );
}
