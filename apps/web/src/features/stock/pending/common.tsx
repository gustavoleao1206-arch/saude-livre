"use client";
import Link from "next/link";
import { ArrowUpRight, Building2, FileSpreadsheet } from "lucide-react";
import { useEffect, useRef } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { validId } from "../center/url";
import { useSession } from "@/lib/session/session-provider";
import { dateLabel, formatMoney, Stamp, SupplyBadge } from "../shared";

export const integer = (value: number) => new Intl.NumberFormat("pt-BR").format(value);
export const pendingHref = (id: string) => `/estoque/cadastro-pendente/${id}`;
export function useApprovalLink(unitId?: string) {
  const { activeUnitId } = useSession();
  const scope = unitId && unitId !== activeUnitId ? `?unidade=${unitId}` : "";
  return (id: string) => `/estoque/aprovacoes${scope}#${id}`;
}
/** Só filtros públicos e validados passam de uma tela à outra. */
export function originFilters(params: URLSearchParams) {
  const selected = new URLSearchParams();
  const unit = params.get("unidade");
  if (unit && (unit === "0" || validId(unit))) selected.set("unidade", unit);
  const vaccine = validId(params.get("vacina"));
  if (vaccine) selected.set("vacina", vaccine);
  if (params.get("situacao") === "completed") selected.set("situacao", "completed");
  for (const key of ["regularizar", "semCusto"]) if (params.get(key) === "1") selected.set(key, "1");
  return selected.size ? `?${selected.toString()}` : "";
}
export function PendingIdentity({
  item,
  showDescription = true,
}: {
  showDescription?: boolean;
  item: { sourceDescription: string; legacyCode: string | null; lotNumber: string | null; expiresOn: string | null };
}) {
  return (
    <div className="space-y-1 break-words">
      {showDescription && <p>{item.sourceDescription}</p>}
      <p>Código antigo: {item.legacyCode ?? "Não informado"}</p>
      <p>{item.lotNumber ? `Lote ${item.lotNumber}` : "Lote não informado"}</p>
      <p>{item.expiresOn ? `Validade ${dateLabel(item.expiresOn)}` : "Validade não informada"}</p>
    </div>
  );
}
export function PendingBadges({ item }: { item: C.StockPendingItem }) {
  const approvalHref = useApprovalLink(item.unitId);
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
  const approvalHref = useApprovalLink(item.unitId);
  const missing = [
    "Apresentação",
    ...(!item.lotNumber ? ["Lote"] : []),
    ...(!item.expiresOn ? ["Validade"] : []),
    ...(item.costVisible && item.unitCostPerDose === null ? ["Custo documentado"] : []),
  ];
  return (
    <section aria-label="Dados do registro" className="surface min-w-0 overflow-hidden break-words">
      <div className="space-y-2 border-b bg-secondary p-4 text-secondary-foreground sm:p-5">
        <div className="flex items-center gap-2 text-sm">
          <Building2 aria-hidden="true" className="size-4 shrink-0" />
          {item.unitName}
        </div>
        <h2 className="text-xl font-semibold tracking-tight">{item.vaccine.name}</h2>
        <PendingBadges item={item} />
      </div>
      <div className="space-y-4 p-4 text-sm sm:p-5">
        <p className="font-medium">
          Doses restantes de iniciais: {integer(item.dosesRemaining)} de {integer(item.dosesInitial)}
        </p>
        {item.status === "open" && !item.pendingRequestId && (
          <div className="space-y-2">
            <h3 className="font-semibold">O que falta</h3>
            <ul className="flex flex-wrap gap-1.5">
              {missing.map((name) => (
                <li key={name} className="rounded-md bg-warning-soft px-2 py-1 text-xs font-medium text-warning">
                  {name}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="space-y-2 border-t pt-4">
          <h3 className="flex items-center gap-2 font-semibold">
            <FileSpreadsheet aria-hidden="true" className="size-4 shrink-0 text-link" />
            Registro de origem
          </h3>
          <PendingIdentity item={item} />
          <p>
            Custo por dose: <PendingCost item={item} />
          </p>
        </div>
        <div className="space-y-2 border-t pt-4 text-xs text-muted-foreground">
          <p>
            Registrado em: <Stamp value={item.registered} />
          </p>
          <Link
            className="inline-flex items-center gap-1.5 text-sm font-medium text-link hover:underline"
            href={approvalHref(item.openingRequestId)}
          >
            Ver saldo inicial
            <ArrowUpRight aria-hidden="true" className="size-4" />
          </Link>
        </div>
      </div>
    </section>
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
