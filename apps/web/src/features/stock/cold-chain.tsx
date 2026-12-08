"use client";
import { RecordControls } from "@/components/ds/record-controls";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFormContext } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  StockPage,
  useStock,
  useLoad,
  LoadState,
  useCursor,
  ListState,
  Section,
  Field,
  StockForm,
  Modal,
  Notice,
  Result,
  SupplyBadge,
  Stamp,
  dateTime,
  Check,
  allPages,
  doseLabel,
  temperatureLabel,
} from "./shared";
import { count as quantity } from "./center/common";
export function localMeasurement(iso: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
  return parts.replace(" ", "T");
}
export function measurementIso(local: string, timeZone: string) {
  const base = Date.parse(`${local}:00Z`);
  if (!Number.isFinite(base)) return "";
  let utc = base;
  for (let i = 0; i < 3; i++) {
    const shown = Date.parse(`${localMeasurement(new Date(utc).toISOString(), timeZone)}:00Z`);
    utc += base - shown;
  }
  return new Date(utc).toISOString();
}
export function ColdChainPage() {
  return (
    <StockPage title="Cadeia de frio">
      <Equipments />
    </StockPage>
  );
}
function Equipments() {
  const { cold, unitId, can, timezone } = useStock(),
    [editing, setEditing] = useState<C.ColdEquipment | "new" | null>(null),
    [toggle, setToggle] = useState<C.ColdEquipment | null>(null),
    [result, setResult] = useState("");
  const data = useLoad(useCallback(() => cold.equipments({ unitId }), [cold, unitId]));
  return (
    <>
      <Result>{result}</Result>
      {can("stock.settings.manage") && <Button onClick={() => setEditing("new")}>Novo equipamento</Button>}
      <LoadState state={data} />
      <div className="grid gap-4 lg:grid-cols-2">
        {data.data?.items.map((e) => (
          <article key={e.id} className="surface space-y-3 p-5">
            <h2 className="font-semibold">
              <Link href={`/estoque/cadeia-de-frio/${e.id}`} className="underline">
                {e.name}
              </Link>
            </h2>
            <p>
              {C.COLD_EQUIPMENT_KIND_LABELS[e.kind]} · {temperatureLabel(e.minC)} a {temperatureLabel(e.maxC)} °C ·{" "}
              {e.status === "active" ? "Ativo" : "Desativado"}
            </p>
            <div className="flex flex-wrap gap-2">
              {e.readingLate && <SupplyBadge warning>Registro atrasado</SupplyBadge>}
              {e.lastReading?.outOfRange && <SupplyBadge warning>Fora da faixa</SupplyBadge>}
            </div>
            <p>
              {e.lastReading
                ? `Última leitura: ${temperatureLabel(e.lastReading.currentC)} °C · ${dateTime(e.lastReading.measuredAt, timezone)}`
                : "Nenhuma leitura registrada"}
            </p>
            <EquipmentControls
              equipment={e}
              onEdit={() => setEditing(e)}
              onDone={() => {
                setResult("Situação do equipamento atualizada");
                data.reload();
              }}
            />
            {can("stock.settings.manage") && e.status !== "active" && (
              <Button variant="outline" onClick={() => setToggle(e)}>
                Reativar
              </Button>
            )}
          </article>
        ))}
      </div>
      {data.data && !data.data.items.length && <p>Nenhum equipamento cadastrado.</p>}
      {editing && (
        <Modal title={editing === "new" ? "Novo equipamento" : "Editar equipamento"} onClose={() => setEditing(null)}>
          <EquipmentForm
            equipment={editing === "new" ? undefined : editing}
            onDone={() => {
              setEditing(null);
              setResult("Equipamento salvo");
              data.reload();
            }}
          />
        </Modal>
      )}
      {toggle && (
        <Modal
          title={toggle.status === "active" ? "Desativar equipamento" : "Reativar equipamento"}
          onClose={() => setToggle(null)}
        >
          <StockForm
            schema={C.VersionedRequestSchema}
            defaults={{ version: toggle.version }}
            onSave={async (v) => {
              if (toggle.status === "active") await cold.deactivateEquipment(toggle.id, v);
              else await cold.reactivateEquipment(toggle.id, v);
              setToggle(null);
              setResult("Situação do equipamento atualizada");
              data.reload();
            }}
          >
            <p>{toggle.name}</p>
          </StockForm>
        </Modal>
      )}
    </>
  );
}
export function ReadingsPage({ id }: { id: string }) {
  return (
    <StockPage title="Leituras de temperatura">
      <Readings id={id} />
    </StockPage>
  );
}
function Readings({ id }: { id: string }) {
  const { cold, stock, unitId, can, timezone, session } = useStock();
  const [editEquipment, setEditEquipment] = useState(false);
  const [out, setOut] = useState(false),
    [editing, setEditing] = useState<C.TemperatureReading | "new" | null>(null),
    [confirming, setConfirming] = useState<C.TemperatureReading | null>(null),
    [excursion, setExcursion] = useState(false),
    [offer, setOffer] = useState(false),
    [result, setResult] = useState("");
  const equipment = useLoad(useCallback(() => cold.equipments({ unitId }), [cold, unitId]));
  const e = equipment.data?.items.find((e) => e.id === id);
  const list = useCursor(
    useCallback(
      (cursor?: string) => cold.readings(id, { cursor, outOfRange: out ? "true" : undefined }),
      [cold, id, out],
    ),
  );
  const balances = useLoad(
    useCallback(() => allPages((cursor) => stock.balances({ unitId, cursor })), [stock, unitId]),
  );
  const schema = z
    .object({
      currentC: z.number(),
      minC: z.number().nullable(),
      maxC: z.number().nullable(),
      measuredAt: z
        .string()
        .transform((v) => (editing && editing !== "new" ? editing.measuredAt : measurementIso(v, timezone))),
      reason: z.string().optional(),
    })
    .transform((v): C.TemperatureReadingCorrectionRequest => ({ ...v, reason: v.reason ?? "" }))
    .pipe(
      C.TemperatureReadingCreateRequestSchema.extend({ reason: z.string() }).superRefine((v, ctx) => {
        if (editing !== "new" && v.reason.trim().length < 3)
          ctx.addIssue({ code: "custom", path: ["reason"], message: "Informe o motivo da correção" });
      }),
    );
  return (
    <>
      <Result focusKey={result}>{result}</Result>
      <LoadState state={equipment} />
      {e && (
        <Section title={e.name}>
          <EquipmentControls
            equipment={e}
            variant="detail"
            onEdit={() => setEditEquipment(true)}
            onDone={() => {
              setResult("Situação do equipamento atualizada");
              equipment.reload();
            }}
          />
          {editEquipment && (
            <Modal title="Editar equipamento" onClose={() => setEditEquipment(false)}>
              <EquipmentForm
                equipment={e}
                onDone={() => {
                  setEditEquipment(false);
                  setResult("Equipamento salvo");
                  equipment.reload();
                }}
              />
            </Modal>
          )}
          <p>
            Faixa: {temperatureLabel(e.minC)} a {temperatureLabel(e.maxC)} °C · Horários em {timezone}
          </p>
          {can("stock.temperature.record") && e.status === "active" && (
            <Button onClick={() => setEditing("new")}>Registrar leitura</Button>
          )}
        </Section>
      )}
      <label className="flex gap-2">
        <input type="checkbox" checked={out} onChange={(ev) => setOut(ev.target.checked)} />
        Somente fora da faixa
      </label>
      <ListState list={list} />
      {list.items.map((r) => (
        <article id={r.id} key={r.id} className="surface space-y-3 p-5">
          <h2 className="font-semibold">{dateTime(r.measuredAt, timezone)}</h2>
          <div className={r.correctedById ? "line-through" : ""}>
            <p>
              Atual: {temperatureLabel(r.currentC)} °C · Mínima: {r.minC === null ? "—" : temperatureLabel(r.minC)} °C ·
              Máxima: {r.maxC === null ? "—" : temperatureLabel(r.maxC)} °C
            </p>
            <p>
              Faixa registrada: {temperatureLabel(r.rangeMinC)} a {temperatureLabel(r.rangeMaxC)} °C
            </p>
          </div>
          {r.outOfRange && <SupplyBadge warning>Fora da faixa</SupplyBadge>}
          <p>
            <Stamp value={r.recorded} />
          </p>
          {r.correctedById && (
            <Link href={`#${r.correctedById}`} className="underline">
              Leitura corrigida — ver correção
            </Link>
          )}
          {r.correctsId && (
            <p>
              Correção: {r.correctionReason} ·{" "}
              <Link className="underline" href={`#${r.correctsId}`}>
                Ver leitura original
              </Link>
            </p>
          )}
          {r.awaitingConfirmation && (
            <div className="space-y-3">
              <SupplyBadge warning>Aguardando confirmação de outra pessoa</SupplyBadge>
              {r.recorded.userId === session.user.id ? (
                <p>A confirmação é de outra pessoa com permissão de liberar a qualidade</p>
              ) : can("stock.quality.release") && e?.unitId === unitId ? (
                <Button
                  variant="outline"
                  onClick={() => {
                    setResult("");
                    setConfirming(r);
                  }}
                >
                  Confirmar correção
                </Button>
              ) : null}
            </div>
          )}
          {r.confirmed && (
            <p>
              Confirmada por <Stamp value={r.confirmed} />
            </p>
          )}
          {r.outOfRange && !r.correctedById && can("stock.quality.release") && (
            <Button variant="outline" onClick={() => setExcursion(true)}>
              Bloquear lotes por excursão
            </Button>
          )}
          <RecordControls
            label={`Leitura ${dateTime(r.measuredAt, timezone)}`}
            edit={{
              onSelect: () => setEditing(r),
              disabledReason: !can("stock.temperature.record")
                ? "Sem permissão para corrigir leituras."
                : r.correctedById
                  ? "Esta leitura já foi corrigida. Altere a leitura mais recente."
                  : null,
            }}
          />
        </article>
      ))}
      {offer && can("stock.quality.release") && (
        <Notice>
          Leitura fora da faixa.{" "}
          <Button variant="outline" onClick={() => setExcursion(true)}>
            Bloquear lotes da unidade por excursão
          </Button>
        </Notice>
      )}
      {editing && (
        <Modal title={editing === "new" ? "Registrar leitura" : "Corrigir leitura"} onClose={() => setEditing(null)}>
          <StockForm
            schema={schema}
            defaults={
              editing === "new"
                ? {
                    currentC: null,
                    minC: null,
                    maxC: null,
                    measuredAt: localMeasurement(new Date().toISOString(), timezone),
                    reason: "",
                  }
                : { ...editing, reason: "", measuredAt: localMeasurement(editing.measuredAt, timezone) }
            }
            onSave={async (v) => {
              const r =
                editing === "new"
                  ? await cold.recordReading(id, v)
                  : await cold.correctReading(id, editing.id, v as C.TemperatureReadingCorrectionRequest);
              setEditing(null);
              setResult(r.outOfRange ? "Leitura registrada fora da faixa" : "Leitura registrada");
              setOffer(r.outOfRange);
              list.reload();
              equipment.reload();
            }}
          >
            <Field name="currentC" label="Temperatura atual (°C)" type="number" />
            <Field name="minC" label="Temperatura mínima (°C)" type="number" />
            <Field name="maxC" label="Temperatura máxima (°C)" type="number" />
            <Field
              name="measuredAt"
              label="Horário da medição"
              type="datetime-local"
              readOnly={editing !== "new"}
              help={
                editing === "new"
                  ? `Fuso ${timezone}. Até 24 horas para trás; não pode ser futuro.`
                  : `Fuso ${timezone}. Horário fixo da leitura original.`
              }
            />
            {editing !== "new" && <Field name="reason" label="Motivo da correção" type="textarea" />}
          </StockForm>
        </Modal>
      )}
      {confirming && (
        <Modal title="Confirmar correção" onClose={() => setConfirming(null)}>
          <StockForm
            schema={z.object({})}
            defaults={{}}
            onSave={async () => {
              await cold.confirmCorrection(id, confirming.id);
              setConfirming(null);
              setResult("Correção confirmada");
              list.reload();
              equipment.reload();
            }}
          >
            <p>
              {e?.name} · {dateTime(confirming.measuredAt, timezone)}
            </p>
            <p>
              Temperatura corrigida: {temperatureLabel(confirming.currentC)} °C · Mínima:{" "}
              {confirming.minC === null ? "—" : temperatureLabel(confirming.minC)} °C · Máxima:{" "}
              {confirming.maxC === null ? "—" : temperatureLabel(confirming.maxC)} °C
            </p>
            <p>Motivo: {confirming.correctionReason}</p>
            <p>
              Registrada por <Stamp value={confirming.recorded} />
            </p>
          </StockForm>
        </Modal>
      )}
      {excursion && (
        <Modal title="Bloquear lotes por excursão" onClose={() => setExcursion(false)}>
          <LoadState state={balances} />
          <StockForm
            schema={z
              .object({ selected: z.record(z.string(), z.boolean()), reason: C.cleanMultilineText(3, 500) })
              .refine((v) => Object.values(v.selected).some(Boolean), {
                path: ["selected"],
                message: "Marque ao menos um lote",
              })}
            defaults={{ selected: {}, reason: "Excursão de temperatura" }}
            onSave={async (v) => {
              // A fachada é por lote: sucesso parcial é informado e a recarga impede repetir os já bloqueados.
              let count = 0;
              try {
                for (const b of balances.data ?? [])
                  if (v.selected[b.lot.id] && b.available > 0) {
                    await stock.createBlock({
                      unitId,
                      lotId: b.lot.id,
                      doses: b.available,
                      origin: "temperature_excursion",
                      reason: v.reason,
                    });
                    count++;
                  }
                setExcursion(false);
                setOffer(false);
                setResult(`${quantity(count, "lote bloqueado", "lotes bloqueados")} por excursão`);
              } catch (error) {
                setResult(
                  `${quantity(count, "lote bloqueado", "lotes bloqueados")} antes da interrupção. Confira o saldo atualizado antes de tentar novamente.`,
                );
                throw error;
              } finally {
                balances.reload();
              }
            }}
          >
            <ExcursionLots>
              {balances.data
                ?.filter((b) => b.available > 0)
                .map((b) => (
                  <Check
                    key={b.lot.id}
                    name={`selected.${b.lot.id}`}
                    label={`${b.lot.lotNumber} · ${b.lot.product.vaccineName} · ${doseLabel(b.available)}`}
                  />
                ))}
            </ExcursionLots>
            <Field name="reason" label="Motivo do bloqueio" type="textarea" />
          </StockForm>
        </Modal>
      )}
    </>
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
      className="space-y-3 focus-visible:outline-2 focus-visible:outline-ring"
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

function EquipmentControls({
  equipment: e,
  variant,
  onEdit,
  onDone,
}: {
  equipment: C.ColdEquipment;
  variant?: "list" | "detail";
  onEdit: () => void;
  onDone: () => void;
}) {
  const { cold, can } = useStock();
  return (
    <RecordControls
      label={e.name}
      variant={variant}
      edit={{
        onSelect: onEdit,
        disabledReason: !can("stock.settings.manage") ? "Sem permissão para gerir equipamentos." : null,
      }}
      remove={{
        effect: "deactivate",
        recordName: "este equipamento",
        disabledReason: !can("stock.settings.manage")
          ? "Sem permissão para gerir equipamentos."
          : e.status !== "active"
            ? "Este equipamento já está inativo."
            : null,
        onConfirm: async () => {
          await cold.deactivateEquipment(e.id, { version: e.version });
          onDone();
        },
      }}
    />
  );
}
function EquipmentForm({ equipment, onDone }: { equipment?: C.ColdEquipment; onDone: () => void }) {
  const { cold, unitId } = useStock();
  const editing = equipment ?? "new";
  return (
    <StockForm
      schema={editing === "new" ? C.ColdEquipmentCreateRequestSchema : C.ColdEquipmentUpdateRequestSchema}
      defaults={editing === "new" ? { unitId, name: "", kind: "refrigerator", minC: 2, maxC: 8 } : editing}
      onSave={async (v) => {
        if (editing === "new") await cold.createEquipment(v as C.ColdEquipmentCreateRequest);
        else await cold.updateEquipment(editing.id, v as C.ColdEquipmentUpdateRequest);
        onDone();
      }}
    >
      <Field name="name" label="Nome do equipamento" />
      <Field name="kind" label="Tipo de equipamento" options={C.COLD_EQUIPMENT_KIND_LABELS} />
      {editing !== "new" && editing.locked && (
        <Notice>Faixa travada pela primeira leitura. Cadastre outro equipamento para mudar a faixa.</Notice>
      )}
      <Field name="minC" label="Faixa mínima (°C)" type="number" disabled={editing !== "new" && editing.locked} />
      <Field name="maxC" label="Faixa máxima (°C)" type="number" disabled={editing !== "new" && editing.locked} />
    </StockForm>
  );
}
