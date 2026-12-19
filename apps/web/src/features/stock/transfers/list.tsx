"use client";
import { RecordControls } from "@/components/ds/record-controls";
import Link from "next/link";
import { useCallback } from "react";
import { useStockLocation, validId } from "../center/url";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { StockPage, useStock, useCursor, ListState, dateTime } from "../shared";
import { useTransfers, TransferBadge, blindTransfer, hasArrivals, plural } from "./shared";
export function TransfersPage() {
  return (
    <StockPage title="Transferências entre unidades">
      <TransfersList />
    </StockPage>
  );
}
function TransfersList() {
  const data = useTransfers();
  const { unitId: active, can, timezone, session } = useStock();
  const { params, update } = useStockLocation();
  const unitId = validId(params.get("unidade")) ?? active;
  const direction = params.get("direcao");
  const tab =
    params.get("abertas") === "1" ? "open" : direction === "outgoing" || direction === "all" ? direction : "incoming";
  const setTab = (value: string) =>
    update({
      abertas: value === "open" ? "1" : undefined,
      direcao: value === "outgoing" || value === "all" ? value : undefined,
    });
  const viewingOther = active !== unitId;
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
              : tab === "open"
                ? { open: "true" }
                : {}),
        }),
      [data, unitId, tab],
    ),
  );
  return (
    <>
      {viewingOther && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span>
            Consulta de {session.units.find((u) => u.id === unitId)?.name ?? "outra unidade"}. Para movimentar o
            estoque, mude a unidade ativa.
          </span>
          <Button variant="outline" onClick={() => update({ unidade: undefined })}>
            Voltar à unidade ativa
          </Button>
        </div>
      )}
      <div className="flex flex-wrap gap-3">
        <Button asChild variant="outline">
          <Link href="/estoque/transferencias/sugestoes">Sugestões de transferência</Link>
        </Button>
        {!viewingOther && can("stock.transfer.request") && (
          <Button asChild>
            <Link href="/estoque/transferencias/pedir">Pedir vacinas</Link>
          </Button>
        )}
        {!viewingOther && can("stock.transfer") && (
          <Button asChild variant="outline">
            <Link href="/estoque/transferencias/enviar">Enviar vacinas e insumos</Link>
          </Button>
        )}
      </div>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Transferências" className="h-auto max-w-full flex-wrap">
          <TabsTrigger value="incoming">A receber</TabsTrigger>
          <TabsTrigger value="outgoing">Enviadas</TabsTrigger>
          <TabsTrigger value="open">Em aberto</TabsTrigger>
          <TabsTrigger value="all">Todas</TabsTrigger>
        </TabsList>
        <TabsContent value={tab} className="space-y-4">
          <div className="hidden grid-cols-5 gap-4 px-4 text-sm text-muted-foreground lg:grid" aria-hidden="true">
            <span>Número</span>
            <span>Origem → destino</span>
            <span>Situação</span>
            <span>Conteúdo</span>
            <span>Data do envio</span>
          </div>
          {list.items.map((t) => (
            <article
              key={t.id}
              className="surface grid min-w-0 gap-3 p-4 text-sm transition-colors hover:border-primary/40 lg:grid-cols-5 lg:items-center lg:gap-4"
            >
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
                {(t.lines.length > 0 || !t.consumables.length) && plural(t.lines.length, "lote", "lotes")}
                {!blindTransfer(t) && t.lines.length > 0 && (
                  <>
                    {" "}
                    ·{" "}
                    {plural(
                      t.lines.reduce((n, l) => n + (l.dosesSent ?? 0), 0),
                      "dose",
                      "doses",
                    )}
                  </>
                )}
                {t.consumables.length > 0 && (
                  <span className="block">{plural(t.consumables.length, "insumo", "insumos")}</span>
                )}
                {t.status === "in_transit" && t.lines.length > 0 && hasArrivals(t) && (
                  <span className="block font-medium text-info">
                    {blindTransfer(t)
                      ? `${t.lines.reduce((n, l) => n + (l.dosesReceived ?? 0), 0)} já recebidas`
                      : `${t.lines.reduce((n, l) => n + (l.dosesSent ?? 0) - (l.dosesReceived ?? 0), 0)} em trânsito`}
                  </span>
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
                      ? "O envio será cancelado com o motivo e tudo volta para o saldo da origem. O lançamento original fica no histórico."
                      : "O pedido será cancelado com o motivo e fica no histórico.",
                  disabledReason: viewingOther
                    ? "Mude para a unidade correspondente."
                    : !t.can.cancel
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
