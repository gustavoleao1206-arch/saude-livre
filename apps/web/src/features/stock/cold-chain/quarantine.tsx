"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFormContext } from "react-hook-form";
import * as C from "@sl/contracts";
import { z } from "zod";
import { problemMessage } from "@/lib/api/problem";
import { useStock, useLoad, Modal, StockForm, Field, Check, Notice, doseLabel, dateTime } from "../shared";
import { QualityLoadState } from "../quality/states";
export function ExcursionDialog({
  reading,
  onClose,
  onDone,
}: {
  reading: C.TemperatureReading;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { cold, stock, unitId, timezone } = useStock();
  const lots = useLoad(useCallback(() => cold.equipmentLots(reading.equipmentId), [cold, reading.equipmentId]));
  const [completed, setCompleted] = useState<string[]>([]);
  const [interrupted, setInterrupted] = useState("");
  const available = lots.data?.items.filter((v) => v.available > 0 && !completed.includes(v.lot.id)) ?? [];
  return (
    <Modal title="Pôr em quarentena os lotes deste equipamento" onClose={onClose}>
      <p>Leitura fora da faixa em {dateTime(reading.measuredAt, timezone)}.</p>
      <Notice>
        Revise os lotes e as doses livres. O bloqueio só será criado ao confirmar. A liberação dependerá de avaliação
        técnica.
      </Notice>
      <QualityLoadState state={lots} />
      {interrupted && (
        <Notice>
          {interrupted} {completed.length} {completed.length === 1 ? "lote bloqueado" : "lotes bloqueados"} antes da
          interrupção. Os lotes concluídos foram removidos da seleção. Revise os saldos e confirme novamente.
        </Notice>
      )}
      {lots.data && !lots.loading && !lots.error && (
        <StockForm
          key={JSON.stringify(available.map((v) => [v.lot.id, v.available]))}
          schema={z
            .object({
              selected: z.record(z.string(), z.boolean()),
              doses: z.record(z.string(), z.number({ error: "Informe as doses" }).int().min(0)),
              reason: C.cleanMultilineText(3, 500),
            })
            .superRefine((v, ctx) => {
              if (!available.some((b) => v.selected[b.lot.id]))
                ctx.addIssue({ code: "custom", path: ["selected"], message: "Marque ao menos um lote" });
              for (const b of available)
                if (v.selected[b.lot.id] && (!v.doses[b.lot.id] || v.doses[b.lot.id]! > b.available))
                  ctx.addIssue({
                    code: "custom",
                    path: ["doses", b.lot.id],
                    message: `Informe de 1 a ${doseLabel(b.available)}`,
                  });
            })}
          defaults={{
            selected: Object.fromEntries(available.map((v) => [v.lot.id, true])),
            doses: Object.fromEntries(available.map((v) => [v.lot.id, v.available])),
            reason: "Excursão de temperatura",
          }}
          label="Confirmar quarentena"
          disabled={!available.length}
          onSave={async (v) => {
            const done = [...completed];
            try {
              for (const b of available)
                if (v.selected[b.lot.id]) {
                  await stock.createBlock({
                    unitId,
                    lotId: b.lot.id,
                    doses: v.doses[b.lot.id]!,
                    origin: "temperature_excursion",
                    equipmentId: reading.equipmentId,
                    readingId: reading.id,
                    reason: v.reason,
                  });
                  done.push(b.lot.id);
                }
              onDone(
                `${done.length} ${done.length === 1 ? "lote posto" : "lotes postos"} em quarentena. Aguardando avaliação técnica.`,
              );
            } catch (error) {
              setCompleted(done);
              setInterrupted(problemMessage(error));
              lots.reload();
              throw error;
            }
          }}
        >
          <ExcursionLots>
            {available.map((b) => (
              <div key={b.lot.id} className="space-y-3 rounded-lg border p-3">
                <Check
                  name={`selected.${b.lot.id}`}
                  label={`${b.lot.lotNumber} · ${b.vaccineName} · ${doseLabel(b.available)} livres`}
                />
                <Field name={`doses.${b.lot.id}`} label={`Doses do lote ${b.lot.lotNumber}`} type="number" />
              </div>
            ))}
          </ExcursionLots>
          {!available.length && <p>Nenhum lote com doses livres neste equipamento.</p>}
          <Field name="reason" label="Motivo do bloqueio" type="textarea" />
        </StockForm>
      )}
    </Modal>
  );
}
function ExcursionLots({ children }: { children: React.ReactNode }) {
  const { getFieldState, formState } = useFormContext();
  const error = getFieldState("selected", formState).error;
  const ref = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (error) ref.current?.focus();
  }, [error]);
  return (
    <fieldset
      ref={ref}
      tabIndex={-1}
      aria-invalid={!!error}
      aria-describedby={error ? "excursion-lots-error" : undefined}
      className="min-w-0 space-y-3 focus-visible:outline-2 focus-visible:outline-ring"
    >
      <legend>Lotes para bloqueio</legend>
      {children}
      {error && (
        <p id="excursion-lots-error" role="alert" className="text-sm text-danger">
          {error.message}
        </p>
      )}
    </fieldset>
  );
}
