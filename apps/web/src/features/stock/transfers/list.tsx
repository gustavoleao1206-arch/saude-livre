"use client";
import { RecordControls } from "@/components/ds/record-controls";
import Link from "next/link";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { StockPage, useStock, useCursor, ListState, dateTime } from "../shared";
import { useTransfers, TransferBadge, blindTransfer } from "./shared";
export function TransfersPage() {
  return (
    <StockPage title="Transferências">
      <TransfersList />
    </StockPage>
  );
}
function TransfersList() {
  const data = useTransfers();
  const { unitId, can, timezone } = useStock();
  const [tab, setTab] = useState("incoming");
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        data.list({
          unitId,
          cursor,
          ...(tab === "incoming"
            ? { direction: "incoming", open: "true" }
            : tab === "outgoing"
              ? { direction: "outgoing" }
              : {}),
        }),
      [data, unitId, tab],
    ),
  );
  return (
    <>
      <div className="flex flex-wrap gap-3">
        <Button asChild variant="outline">
          <Link href="/estoque/transferencias/sugestoes">Sugestões de transferência</Link>
        </Button>
        {can("stock.transfer.request") && (
          <Button asChild>
            <Link href="/estoque/transferencias/pedir">Pedir vacinas</Link>
          </Button>
        )}
        {can("stock.transfer") && (
          <Button asChild variant="outline">
            <Link href="/estoque/transferencias/enviar">Enviar vacinas</Link>
          </Button>
        )}
      </div>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Transferências">
          <TabsTrigger value="incoming">A receber</TabsTrigger>
          <TabsTrigger value="outgoing">Enviadas</TabsTrigger>
          <TabsTrigger value="all">Todas</TabsTrigger>
        </TabsList>
        <TabsContent value={tab} className="space-y-4">
          <div className="hidden grid-cols-5 gap-4 px-4 text-sm text-muted-foreground lg:grid" aria-hidden="true">
            <span>Número</span>
            <span>Origem → destino</span>
            <span>Situação</span>
            <span>Lotes e doses</span>
            <span>Data do envio</span>
          </div>
          {list.items.map((t) => (
            <article key={t.id} className="surface grid min-w-0 gap-4 p-4 text-sm lg:grid-cols-5">
              <Link
                className="font-semibold underline focus-visible:outline-2 focus-visible:outline-ring"
                href={`/estoque/transferencias/${t.id}`}
              >
                Transferência {t.number}
              </Link>
              <p className="break-words">
                {t.fromUnit.name} → {t.toUnit.name}
              </p>
              <TransferBadge transfer={t} />
              <p>
                {t.lines.length} lotes
                {!blindTransfer(t) && t.lines.length > 0 && (
                  <>
                    {" "}
                    · {new Intl.NumberFormat("pt-BR").format(t.lines.reduce((n, l) => n + (l.dosesSent ?? 0), 0))} doses
                  </>
                )}
              </p>
              <p>{t.dispatched ? dateTime(t.dispatched.at, timezone) : "Ainda não enviada"}</p>
              <RecordControls
                label={`Transferência ${t.number}`}
                remove={{
                  effect: t.status === "in_transit" ? "reverse" : "cancel",
                  recordName: "esta transferência",
                  reason: { kind: "text" },
                  description:
                    t.status === "in_transit"
                      ? "O envio será cancelado com o motivo e as doses voltam para a origem. O lançamento original fica no histórico."
                      : "O pedido será cancelado com o motivo e fica no histórico.",
                  disabledReason: !t.can.cancel
                    ? "A situação ou sua permissão nesta unidade não permite cancelar esta transferência."
                    : null,
                  onConfirm: async (reason) => {
                    await data.cancel(t.id, { version: t.version, reason });
                    list.reload();
                  },
                }}
              />
            </article>
          ))}
          <ListState list={list} />
        </TabsContent>
      </Tabs>
    </>
  );
}
