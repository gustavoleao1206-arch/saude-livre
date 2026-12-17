"use client";
import { useFrontDesk } from "./rollout";
import { DeskQueue } from "./desk-queue";
import { SaleRecordControls } from "./detail";
import { Filter } from "@/features/finance/shared";
import { Checkbox } from "@/components/ui/checkbox";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  CommercePage,
  useCommerce,
  useCursor,
  ListState,
  Table,
  formatMoney,
  dateTime,
  SupplyBadge,
  Notice,
  useLoad,
  LoadState,
  allPages,
} from "./shared";
export function SalesListPage() {
  const active = useFrontDesk();
  return <CommercePage title="Vendas">{active ? <DeskQueue /> : <SalesList />}</CommercePage>;
}
function SalesList() {
  const { sales, companies, unitId, can, timezone } = useCommerce();
  const [companyId, setCompanyId] = useState("");
  const companyOptions = useLoad(
    useCallback(
      () => (can("companies.read") ? allPages((cursor) => companies.companies({ cursor })) : Promise.resolve([])),
      [companies, can],
    ),
  );
  const [status, setStatus] = useState("");
  const [payment, setPayment] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [over, setOver] = useState(false);
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        sales.list({
          unitId,
          status: status ? C.SaleStatusSchema.parse(status) : undefined,
          paymentStatus: payment ? C.SalePaymentStatusSchema.parse(payment) : undefined,
          from: from || undefined,
          to: to || undefined,
          companyId: companyId || undefined,
          unpaidOver24h: over ? "true" : undefined,
          cursor,
        }),
      [sales, unitId, status, payment, from, to, over, companyId],
    ),
  );
  const alerts = useLoad(useCallback(() => sales.alerts({ unitId }), [sales, unitId]));
  return (
    <>
      {can("sales.write") && (
        <Button asChild>
          <Link href="/vendas/nova">Nova venda</Link>
        </Button>
      )}
      {can("sales.cash.operate") && (
        <Button asChild variant="outline">
          <Link href="/vendas/outra-unidade">Receber venda de outra unidade</Link>
        </Button>
      )}
      <LoadState state={alerts} />
      {!!alerts.data?.items.length && (
        <Notice>
          {alerts.data.items.length} avisos na unidade:{" "}
          {Array.from(new Set(alerts.data.items.map((a) => a.message))).join(" · ")}
        </Notice>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Filter
          label="Situação"
          value={status}
          onChange={setStatus}
          options={{ "": "Todas", ...C.SALE_STATUS_LABELS }}
        />
        <Filter
          label="Pagamento"
          value={payment}
          onChange={setPayment}
          options={{ "": "Todos", ...C.SALE_PAYMENT_STATUS_LABELS }}
        />
        {can("companies.read") && (
          <Filter
            label="Empresa"
            emptyLabel="Todas / todos"
            value={companyId}
            onChange={setCompanyId}
            options={Object.fromEntries((companyOptions.data ?? []).map((c) => [c.id, c.corporateName]))}
          />
        )}
        <Filter label="De" type="date" value={from} onChange={setFrom} />
        <Filter label="Até" type="date" value={to} onChange={setTo} />
      </div>
      <label className="flex items-center gap-2">
        <Checkbox checked={over} onCheckedChange={(v) => setOver(v === true)} />
        Sem pagamento há mais de 24 h
      </label>
      <Table
        caption="Vendas da unidade ativa"
        labels={[
          "Venda",
          "Situação",
          "Pagamento",
          "Pagador e itens",
          "Total",
          "Saldo em aberto",
          "Criada em / por",
          "Ações",
        ]}
      >
        {list.items.map((r) => (
          <tr key={r.id}>
            <td>
              <Link className="font-medium text-primary underline dark:text-foreground" href={`/vendas/${r.id}`}>
                {r.number ? `Venda ${r.number}` : "Rascunho"}
              </Link>
            </td>
            <td>
              <SupplyBadge>{C.SALE_STATUS_LABELS[r.status]}</SupplyBadge>
            </td>
            <td>{C.SALE_PAYMENT_STATUS_LABELS[r.paymentStatus]}</td>
            <td>
              <p>{r.customerKind === "company" ? r.companyName : r.payerName}</p>
              <p className="min-w-40 text-xs text-muted-foreground">{r.itemsLabel}</p>
            </td>
            <td className="whitespace-nowrap">{formatMoney(r.total)}</td>
            <td className="whitespace-nowrap">{formatMoney(r.openBalance)}</td>
            <td>
              <p>{dateTime(r.createdAt, timezone)}</p>
              <p>{r.createdByName}</p>
            </td>
            <td>
              <SaleRecordControls sale={r} onChange={list.reload} />
            </td>
          </tr>
        ))}
      </Table>
      <ListState list={list} />
    </>
  );
}
