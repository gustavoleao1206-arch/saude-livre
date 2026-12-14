"use client";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { dateLabel, formatMoney, Stamp, SupplyBadge } from "../shared";

export const integer = (value: number) => new Intl.NumberFormat("pt-BR").format(value);
export const pendingHref = (id: string) => `/estoque/cadastro-pendente/${id}`;
export const approvalHref = (id: string) => `/estoque/aprovacoes#${id}`;
export function PendingIdentity({
  item,
}: {
  item: { sourceDescription: string; legacyCode: string | null; lotNumber: string | null; expiresOn: string | null };
}) {
  return (
    <div className="space-y-1 break-words">
      <p>{item.sourceDescription}</p>
      <p>Código antigo: {item.legacyCode ?? "Não informado"}</p>
      <p>{item.lotNumber ? `Lote ${item.lotNumber}` : "Lote não informado"}</p>
      <p>{item.expiresOn ? `Validade ${dateLabel(item.expiresOn)}` : "Validade não informada"}</p>
    </div>
  );
}
export function PendingBadges({ item }: { item: C.StockPendingItem }) {
  return (
    <div className="flex flex-wrap gap-2">
      <SupplyBadge warning={item.status === "open"}>{C.STOCK_PENDING_ITEM_STATUS_LABELS[item.status]}</SupplyBadge>
      {item.expired && <SupplyBadge warning>Validade vencida</SupplyBadge>}
      {item.pendingRequestId && (
        <Link className="underline" href={approvalHref(item.pendingRequestId)}>
          <SupplyBadge warning>Aguardando aprovação</SupplyBadge>
        </Link>
      )}
    </div>
  );
}
export function PendingCost({ item }: { item: C.StockPendingItem }) {
  return (
    <>
      {!item.costVisible
        ? "Custo oculto (sem permissão de custos)"
        : item.unitCostPerDose === null
          ? "Sem custo informado"
          : formatMoney(item.unitCostPerDose, item.unitCostPerDose.split(".")[1]?.length === 4 ? 4 : 2)}
    </>
  );
}
export function PendingSummary({ item }: { item: C.StockPendingItem }) {
  return (
    <div className="space-y-3 break-words">
      <h2 className="font-semibold">{item.vaccine.name}</h2>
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
    </div>
  );
}
export function LinesError({ name = "lines", related }: { name?: string; related?: string }) {
  const { getFieldState, formState, control, clearErrors } = useFormContext();
  const error = getFieldState(name, formState).error;
  const values = useWatch({ control, name: [name, related ?? name] });
  const signature = JSON.stringify(values);
  const previous = useRef(signature);
  useEffect(() => {
    // Erros de grupo não pertencem a um input registrado: libere a revalidação após corrigir as linhas.
    if (previous.current !== signature && error?.message) clearErrors(name);
    previous.current = signature;
  }, [signature, error?.message, clearErrors, name]);
  return (
    <div id={`${name}-error`}>
      {error?.message && (
        <p role="alert" className="text-sm text-danger">
          {error.message}
        </p>
      )}
    </div>
  );
}
