"use client";
import { DeferredRecordControls } from "@/components/ds/record-controls";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { Table, TableHeader, TableHead, TableRow, TableBody, TableCell } from "@/components/ui/table";
import {
  allPages,
  dateLabel,
  dateTime,
  Filter,
  ListState,
  SupplyBadge,
  SupplyError,
  SupplyPage,
  useCursor,
  useLoad,
  useSupplies,
} from "./shared";
import { formatMoney } from "./money";
export function PurchasesPage() {
  return (
    <SupplyPage title="Pedidos de compra" permission="purchases.read">
      <PurchaseList />
    </SupplyPage>
  );
}
function PurchaseList() {
  const session = useSession();
  const router = useRouter();
  const { purchases, suppliers } = useSupplies();
  const [status, setStatus] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [unitId, setUnitId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [queue, setQueue] = useState(false);
  const invalid = !!from && !!to && from > to;
  const list = useCursor(
    useCallback(
      (cursor) =>
        invalid
          ? Promise.resolve({ items: [], nextCursor: null })
          : purchases.list({
              status: (status as C.PurchaseOrderStatus) || undefined,
              supplierId: supplierId || undefined,
              unitId: unitId || undefined,
              from: from || undefined,
              to: to || undefined,
              awaitingMyApproval: queue ? "true" : undefined,
              cursor,
            }),
      [purchases, status, supplierId, unitId, from, to, queue, invalid],
    ),
  );
  const sellers = useLoad(
    useCallback(
      () =>
        session.permissions.includes("suppliers.read")
          ? allPages((cursor) => suppliers.list({ cursor, limit: 100 }))
          : Promise.resolve([]),
      [suppliers, session.permissions],
    ),
  );
  return (
    <>
      <div className="flex flex-wrap gap-3">
        {session.permissions.includes("purchases.write") && (
          <>
            <Button asChild>
              <Link href="/compras/novo">Novo pedido</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href="/compras/sugestao">Sugestão de compra</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href="/compras/cotacoes">Cotações</Link>
            </Button>
          </>
        )}
        {session.permissions.includes("stock.costs.read") && (
          <Button asChild variant="outline">
            <Link href="/compras/comparativo">Comparativo de fornecedores</Link>
          </Button>
        )}
        {session.networkPermissions.includes("admin.settings.manage") && (
          <Button asChild variant="outline">
            <Link href="/compras/alcadas">Alçadas de aprovação</Link>
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-3" aria-label="Filas de pedidos">
        <Button variant={!queue ? "default" : "outline"} aria-pressed={!queue} onClick={() => setQueue(false)}>
          Todos os pedidos
        </Button>
        {session.permissions.includes("purchases.approve") && (
          <Button
            variant={queue ? "default" : "outline"}
            aria-pressed={queue}
            className="h-auto min-h-11 whitespace-normal"
            onClick={() => setQueue(true)}
          >
            Aguardando minha aprovação{queue ? ` (${list.items.length} nesta página)` : ""}
          </Button>
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Filter
          label="Situação"
          value={status}
          onChange={setStatus}
          options={{ "": "Todas", ...C.PURCHASE_ORDER_STATUS_LABELS }}
        />
        <Filter
          label="Fornecedor"
          value={supplierId}
          onChange={setSupplierId}
          options={{
            "": "Todos",
            ...Object.fromEntries((sellers.data ?? []).map((s) => [s.id, s.tradeName ?? s.corporateName])),
          }}
        />
        <Filter
          label="Unidade"
          value={unitId}
          onChange={setUnitId}
          options={{ "": "Todas as disponíveis", ...Object.fromEntries(session.units.map((u) => [u.id, u.name])) }}
        />
        <Filter label="Criados de" type="date" value={from} onChange={setFrom} />
        <Filter label="Criados até" type="date" value={to} onChange={setTo} />
      </div>
      {invalid && (
        <p role="alert" className="text-danger">
          A data final deve ser igual ou posterior à inicial
        </p>
      )}
      <SupplyError error={sellers.error} reload={sellers.reload} />
      <div className="min-w-0 rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              {["Pedido", "Unidade", "Fornecedor", "Situação", "Total", "Previsão", "Criado em", "Ações"].map((h) => (
                <TableHead key={h}>{h}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.items.map((o) => (
              <TableRow key={o.id}>
                <TableCell>
                  <Link className="font-semibold text-link underline" href={`/compras/${o.id}`}>
                    Pedido {o.number}
                  </Link>
                </TableCell>
                <TableCell>{o.unitName}</TableCell>
                <TableCell>{o.supplier.name}</TableCell>
                <TableCell>
                  <SupplyBadge warning={o.status === "submitted"}>
                    {C.PURCHASE_ORDER_STATUS_LABELS[o.status]}
                  </SupplyBadge>
                </TableCell>
                <TableCell className="font-medium tabular-nums">{formatMoney(o.total)}</TableCell>
                <TableCell>{dateLabel(o.expectedOn)}</TableCell>
                <TableCell>
                  {dateTime(o.createdAt, session.units.find((u) => u.id === session.activeUnitId)!.timezone)}
                </TableCell>
                <TableCell>
                  <DeferredRecordControls label={`Pedido ${o.number}`} load={() => purchases.get(o.id)}>
                    {(record) => ({
                      edit: {
                        onSelect: () => router.push(`/compras/${record.id}/editar`),
                        disabledReason: !session.permissions.includes("purchases.write")
                          ? "Sem permissão para alterar pedidos."
                          : record.status !== "draft"
                            ? "Somente o rascunho pode ser alterado."
                            : null,
                      },
                      remove: {
                        effect: "cancel",
                        recordName: "este pedido",
                        reason: { kind: "text" },
                        description: "O pedido será cancelado com o motivo. O número e o histórico serão preservados.",
                        disabledReason: !session.permissions.includes("purchases.write")
                          ? "Sem permissão para cancelar pedidos."
                          : !record.allowedActions.includes("cancel")
                            ? "A situação deste pedido não permite cancelamento."
                            : null,
                        onConfirm: async (reason) => {
                          await purchases.cancel(record.id, { version: record.version, reason });
                          list.reload();
                        },
                      },
                    })}
                  </DeferredRecordControls>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ListState list={list} />
    </>
  );
}
