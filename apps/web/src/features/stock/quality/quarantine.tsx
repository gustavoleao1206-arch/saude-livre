"use client";
import * as C from "@sl/contracts";
import { z } from "zod";
import { useFormContext } from "react-hook-form";
import { Field, StockForm, useStock, doseLabel } from "../shared";

export function QuarantineForm({ balances, onDone }: { balances: C.StockBalance[]; onDone: () => void }) {
  const { stock, unitId } = useStock();
  const schema = z
    .object({
      lotId: z.string(),
      doses: z.number({ error: "Informe as doses" }),
      quarantineReason: C.StockQuarantineReasonSchema,
      reason: z.string(),
      note: z.string().trim().max(400, "Use até 400 caracteres"),
    })
    .superRefine((v, ctx) => {
      if (v.quarantineReason === "other" && v.reason.trim().length < 3)
        ctx.addIssue({ code: "custom", path: ["reason"], message: "Descreva o outro motivo (ao menos 3 caracteres)" });
    })
    .transform((v): C.StockBlockCreateRequest => ({
      unitId,
      lotId: v.lotId,
      doses: v.doses,
      origin: "quarantine" as const,
      quarantineReason: v.quarantineReason,
      reason: [
        v.quarantineReason === "other" ? v.reason.trim() : C.STOCK_QUARANTINE_REASON_LABELS[v.quarantineReason],
        v.note,
      ]
        .filter(Boolean)
        .join(" — "),
    }))
    .pipe(C.StockBlockCreateRequestSchema);
  return (
    <StockForm
      schema={schema}
      defaults={{ lotId: "", doses: null, quarantineReason: "", reason: "", note: "" }}
      onSave={async (v) => {
        await stock.createBlock(v);
        onDone();
      }}
      label="Pôr em quarentena"
    >
      <Field
        name="lotId"
        label="Lote"
        options={Object.fromEntries(
          balances
            .filter((b) => b.onHand > 0)
            .map((b) => [
              b.lot.id,
              `${b.lot.lotNumber} · ${b.lot.product.vaccineName} · ${doseLabel(b.available)} ${b.available === 1 ? "disponível" : "disponíveis"}`,
            ]),
        )}
      />
      <Field name="doses" label="Quantidade de doses" type="number" />
      <Field name="quarantineReason" label="Motivo da quarentena" options={C.STOCK_QUARANTINE_REASON_LABELS} />
      <OtherReason />
      <Field
        name="note"
        label="Observação (opcional)"
        type="textarea"
        help="Até 400 caracteres. Será registrada junto ao motivo."
      />
    </StockForm>
  );
}
function OtherReason() {
  const { watch } = useFormContext();
  return watch("quarantineReason") === "other" ? (
    <Field name="reason" label="Descrição do outro motivo" type="textarea" />
  ) : null;
}
