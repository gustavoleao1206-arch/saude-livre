"use client";
import { useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ProblemError } from "@/lib/api/problem";
import { PatientPicker } from "../patient-picker";
import { DosePicker, useDoseOptions, type SelectedDose } from "../dose-picker";
import { useAppointments, useMutation, Modal, SupplyError, selectClass, FieldError } from "../shared";
export function FitInDialog({
  next,
  onClose,
  onDone,
}: {
  next: C.AppointmentNextAvailable;
  onClose: () => void;
  onDone: (name: string) => void;
}) {
  const [patient, setPatient] = useState<C.PatientListItem>();
  return (
    <Modal
      title="Encaixe na unidade ativa"
      description="A pessoa já está na unidade e entrará na fila de atendimento."
      onClose={onClose}
    >
      <PatientPicker value={patient} onChange={setPatient} />
      {patient && (
        <FitInForm key={patient.id} patient={patient} next={next} onDone={() => onDone(patient.displayName)} />
      )}
    </Modal>
  );
}
function FitInForm({
  patient,
  next,
  onDone,
}: {
  patient: C.PatientListItem;
  next: C.AppointmentNextAvailable;
  onDone: () => void;
}) {
  const { api, unitId, can, unit } = useAppointments();
  const options = useDoseOptions(patient);
  const [items, setItems] = useState<SelectedDose[]>([]);
  const [mode, setMode] = useState<C.AppointmentFitInMode>("slot");
  const [reason, setReason] = useState<C.AppointmentOverbookReason | "">("");
  const action = useMutation();
  const noSlot = action.error instanceof ProblemError && action.error.code === "appointment.no_free_slot_today";
  const explanations = {
    slot: "Ocupa o próximo horário livre de hoje e registra a chegada.",
    extra: "Entra fora da grade, com autorização e motivo.",
    walk_in: "Entra direto na fila, sem ocupar horário.",
  };
  return (
    <form
      method="post"
      className="mt-4 space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(
          () =>
            api.fitIn({
              unitId,
              patientId: patient.id,
              mode,
              items: items.map((i) => i.input),
              ...(mode === "extra" && reason ? { reason } : {}),
            }),
          onDone,
        );
      }}
    >
      <DosePicker options={options} items={items} setItems={setItems} fields={action.fields} />
      <fieldset className="space-y-3" disabled={action.busy}>
        <legend className="mb-2 font-semibold">Modo do encaixe</legend>
        <RadioGroup value={mode} onValueChange={(v) => setMode(v as C.AppointmentFitInMode)}>
          {C.APPOINTMENT_FIT_IN_MODES.map((m) => (
            <label key={m} className="flex items-start gap-3 rounded-lg border p-3">
              <RadioGroupItem
                value={m}
                disabled={m === "extra" && !can("appointments.fit_in_extra")}
                aria-label={C.APPOINTMENT_FIT_IN_MODE_LABELS[m]}
              />
              <span>
                {C.APPOINTMENT_FIT_IN_MODE_LABELS[m]}
                {m === "extra" && !can("appointments.fit_in_extra") && " · Precisa do Gerente"}
                <span className="block text-sm text-muted-foreground">{explanations[m]}</span>
              </span>
            </label>
          ))}
        </RadioGroup>
        {mode === "slot" && next.first?.date === C.localDateTimeOf(new Date(), unit.timezone).date && (
          <p>Próximo horário de hoje: {next.first.time}</p>
        )}
        {mode === "extra" && (
          <label className="block space-y-2">
            Motivo do encaixe extraordinário
            <select
              required
              className={selectClass}
              value={reason}
              onChange={(e) => setReason(e.target.value as C.AppointmentOverbookReason)}
            >
              <option value="">Selecione o motivo</option>
              {Object.entries(C.APPOINTMENT_OVERBOOK_REASON_LABELS).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
            <FieldError message={action.fields.reason} />
          </label>
        )}
      </fieldset>
      <SupplyError error={action.error} />
      {noSlot && (
        <div className="flex flex-wrap gap-2">
          {can("appointments.fit_in_extra") && (
            <Button type="button" variant="outline" onClick={() => setMode("extra")}>
              Trocar para extraordinário
            </Button>
          )}
          <Button type="button" variant="outline" onClick={() => setMode("walk_in")}>
            Trocar para demanda espontânea
          </Button>
        </div>
      )}
      <Button
        type="submit"
        loading={action.busy}
        disabled={!items.length || !next.openNow || (mode === "extra" && !reason)}
      >
        Entrar na fila
      </Button>
    </form>
  );
}
