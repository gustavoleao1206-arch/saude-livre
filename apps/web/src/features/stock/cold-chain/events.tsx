"use client";
import { useCallback, useState } from "react";
import { useFormContext } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  useStock,
  useCursor,
  Section,
  Filter,
  Modal,
  StockForm,
  Field,
  Notice,
  Result,
  dateTime,
  dateLabel,
  Stamp,
} from "../shared";
import { StockAttachmentsToggle } from "../attachments";
import { QualityListState } from "../quality/states";
import { localMeasurement, measurementIso } from "./time";
export function EquipmentEvents({ id, onDone }: { id: string; onDone: () => void }) {
  const { cold, can, timezone } = useStock();
  const [kind, setKind] = useState(""),
    [editing, setEditing] = useState(false),
    [result, setResult] = useState("");
  const list = useCursor(
    useCallback(
      (cursor?: string) => cold.events(id, { cursor, kind: kind ? (kind as C.ColdEquipmentEventKind) : undefined }),
      [cold, id, kind],
    ),
  );
  const schema = z
    .object({
      kind: C.ColdEquipmentEventKindSchema,
      startedAt: z.string(),
      endedAt: z.string(),
      description: z.string(),
      nextDueOn: z.string(),
      reference: z.string(),
    })
    .transform((v): C.ColdEquipmentEventCreateRequest => ({
      ...v,
      startedAt: measurementIso(v.startedAt, timezone),
      endedAt: v.endedAt ? measurementIso(v.endedAt, timezone) : null,
      nextDueOn: C.COLD_EQUIPMENT_EVENT_KINDS_WITH_DUE.includes(v.kind) ? v.nextDueOn || null : null,
      reference: v.reference || null,
    }))
    .pipe(C.ColdEquipmentEventCreateRequestSchema);
  return (
    <Section title="Ocorrências do equipamento">
      <Result focusKey={result}>{result}</Result>
      <Filter
        label="Tipo de ocorrência"
        value={kind}
        onChange={setKind}
        options={{ "": "Todos", ...C.COLD_EQUIPMENT_EVENT_KIND_LABELS }}
      />
      {can("stock.temperature.record") && <Button onClick={() => setEditing(true)}>Registrar ocorrência</Button>}
      <QualityListState list={list} />
      {list.items.map((v) => (
        <article key={v.id} className="min-w-0 space-y-2 break-words rounded-lg border p-4">
          <h3 className="font-semibold">{C.COLD_EQUIPMENT_EVENT_KIND_LABELS[v.kind]}</h3>
          <p>
            Início: {dateTime(v.startedAt, timezone)} · Fim:{" "}
            {v.endedAt ? dateTime(v.endedAt, timezone) : "Não informado"}
          </p>
          <p className="whitespace-pre-wrap">{v.description}</p>
          {v.nextDueOn && <p>Próxima data: {dateLabel(v.nextDueOn)}</p>}
          {v.reference && <p>Referência: {v.reference}</p>}
          <p>
            Registrada por <Stamp value={v.recorded} />
          </p>
          <StockAttachmentsToggle
            ownerType="equipment_event"
            ownerId={v.id}
            canUpload={can("stock.temperature.record")}
            label={`${C.COLD_EQUIPMENT_EVENT_KIND_LABELS[v.kind]} de ${dateTime(v.startedAt, timezone)}`}
          />
        </article>
      ))}
      {editing && (
        <Modal title="Registrar ocorrência" onClose={() => setEditing(false)}>
          <StockForm
            schema={schema}
            defaults={{
              kind: "",
              startedAt: localMeasurement(new Date().toISOString(), timezone),
              endedAt: "",
              description: "",
              nextDueOn: "",
              reference: "",
            }}
            onSave={async (v) => {
              await cold.recordEvent(id, v);
              setEditing(false);
              setResult("Ocorrência registrada");
              list.reload();
              onDone();
            }}
            label="Registrar ocorrência"
          >
            <Notice>A ocorrência não se apaga. Para corrigir um registro, inclua outra ocorrência.</Notice>
            <Field name="kind" label="Tipo" options={C.COLD_EQUIPMENT_EVENT_KIND_LABELS} />
            <Field
              name="startedAt"
              label="Início"
              type="datetime-local"
              help={`Fuso ${timezone}. Até ${C.COLD_EQUIPMENT_EVENT_MAX_DELAY_DAYS} dias antes; nunca no futuro.`}
            />
            <Field
              name="endedAt"
              label="Fim (opcional)"
              type="datetime-local"
              help="Depois do início e nunca no futuro."
            />
            <Field name="description" label="Descrição" type="textarea" />
            <NextDueField />
            <Field name="reference" label="Referência (certificado ou ordem de serviço)" />
          </StockForm>
        </Modal>
      )}
    </Section>
  );
}
function NextDueField() {
  const { watch } = useFormContext();
  return C.COLD_EQUIPMENT_EVENT_KINDS_WITH_DUE.includes(watch("kind")) ? (
    <Field name="nextDueOn" label="Próxima data" type="date" />
  ) : null;
}
