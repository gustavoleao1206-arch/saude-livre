"use client";
import { useMemo } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Badge } from "@/components/ui/badge";
import { useSession } from "@/lib/session/session-provider";
import { createStockTransfersData } from "../transfers-data";
import { contractInput } from "@/features/sales/validation";
export { SupplyForm as TransferForm } from "@/features/sales/form-errors";
export function useTransfers() {
  const session = useSession();
  return useMemo(() => createStockTransfersData(session), [session]);
}
export const temperatureInput = z
  .string()
  .trim()
  .regex(/^-?\d+(?:[,.]\d)?$/, "Informe a temperatura com até 1 casa decimal")
  .transform((s) => Number(s.replace(",", ".")))
  .pipe(C.TemperatureSchema);
/** A temperatura digitada vira número. Sem vacina na caixa, o campo nem aparece e vai nula. */
export function withTemperature<S extends z.ZodType>(
  schema: S,
  hasVaccine: (value: Record<string, unknown>) => boolean = () => true,
) {
  const check = contractInput(schema);
  return z.looseObject({}).transform((value, ctx) => {
    if (!hasVaccine(value)) return check({ ...value, temperature: null }, ctx);
    const temperature = temperatureInput.safeParse(value.temperature);
    if (temperature.success) return check({ ...value, temperature: temperature.data }, ctx);
    for (const { message } of temperature.error.issues)
      ctx.addIssue({ code: "custom", path: ["temperature"], message });
    return z.NEVER;
  });
}
const colors: Record<C.StockTransferStatus, string> = {
  requested: "bg-info-soft text-info",
  in_transit: "bg-info-soft text-info",
  discrepancy: "bg-warning-soft text-warning",
  rejected: "bg-danger-soft text-danger",
  cancelled: "bg-muted text-muted-foreground",
  received: "bg-success-soft text-success",
  resolved: "bg-success-soft text-success",
};
export const hasArrivals = (transfer: C.StockTransfer) =>
  transfer.lines.some((line) => (line.dosesReceived ?? 0) > 0) ||
  transfer.consumables.some((line) => (line.quantityReceived ?? 0) > 0);
export const plural = (n: number, one: string, many: string) =>
  `${new Intl.NumberFormat("pt-BR").format(n)} ${n === 1 ? one : many}`;
/** O que a transferência leva, para os botões: vacinas, insumos ou os dois. */
export const cargo = (t: C.StockTransfer) =>
  !t.consumables.length ? "vacinas" : t.lines.length ? "vacinas e insumos" : "insumos";
export function TransferBadge({ transfer }: { transfer: C.StockTransfer }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Badge className={`h-auto whitespace-normal ${colors[transfer.status]}`}>
        {transfer.status === "requested" && transfer.approved
          ? "Aprovada para envio"
          : C.STOCK_TRANSFER_STATUS_LABELS[transfer.status]}
      </Badge>
      {transfer.status === "in_transit" && hasArrivals(transfer) && (
        <Badge className="bg-success-soft text-success">Recebimento parcial</Badge>
      )}
      {transfer.crossEntity && (
        <Badge variant="outline">{transfer.sameCompany ? "Matriz e Filial" : "Entre CNPJs"}</Badge>
      )}
      {transfer.fiscalIssues.some((issue) => !issue.resolved) && (
        <Badge className="h-auto bg-warning-soft whitespace-normal text-warning">Nota a ajustar</Badge>
      )}
    </div>
  );
}
export function LotLabel({ lot }: { lot: C.StockLotRef }) {
  return (
    <>
      <strong>
        {lot.product.vaccineName} · {lot.product.tradeName}
      </strong>
      <span className="block">
        Lote {lot.lotNumber} · Validade {lot.expiresOn.split("-").reverse().join("/")}
      </span>
    </>
  );
}
export const blindTransfer = (t: C.StockTransfer) =>
  t.can.receive || t.lines.some((l) => l.dosesSent === null) || t.consumables.some((c) => c.quantitySent === null);
