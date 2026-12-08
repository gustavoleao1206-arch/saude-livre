"use client";
import { ProblemError } from "@/lib/api/problem";
import { NextAvailable } from "./agenda/next-available";
import { AttendActions } from "./agenda/attend-actions";
import { RecordControls } from "@/components/ds/record-controls";
import { useCallback, useState } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { AppointmentPackageCoverage } from "./package-coverage";
import { Button } from "@/components/ui/button";
import { SlotPicker, type SlotChoice } from "./slot-picker";
import {
  useAppointments,
  useAppointmentClock,
  useLoad,
  useMutation,
  Modal,
  SupplyError,
  Loading,
  selectClass,
  date,
  linkClass,
  FieldError,
} from "./shared";
export function AppointmentActions({
  appointment: a,
  timezone,
  reload,
  contact = false,
  variant = "list",
}: {
  appointment: C.Appointment;
  timezone: string;
  reload: () => void;
  contact?: boolean;
  variant?: "list" | "detail";
}) {
  const { api, can } = useAppointments();
  const now = useAppointmentClock();
  const [dialog, setDialog] = useState<"cancel" | "reschedule" | "contact">();
  const [result, setResult] = useState<C.AppointmentDetail>();
  const action = useMutation(reload);
  const open = a.status === "scheduled" || a.status === "confirmed";
  const missed = a.status === "no_show";
  const label = `${date(a.date)} às ${a.time} · ${a.patient.name}`;
  const blocked = !can("appointments.manage")
    ? "Sem permissão para gerir agendamentos."
    : !open
      ? "Somente agendamentos marcados ou confirmados podem ser alterados ou cancelados."
      : null;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {open && can("appointments.manage") && (
          <RecordControls
            label={label}
            variant={variant}
            edit={{ onSelect: () => setDialog("reschedule"), disabledReason: blocked }}
            remove={{
              effect: "cancel",
              recordName: "este agendamento",
              disabledReason: blocked,
              reason: {
                kind: "options",
                label: "Motivo",
                options: (["patient_request", "unit_request", "other"] as const).map((value) => ({
                  value,
                  label: C.APPOINTMENT_CANCEL_REASON_LABELS[value],
                })),
              },
              onConfirm: async (reason) => {
                await api.cancel(a.id, C.AppointmentCancelRequestSchema.parse({ version: a.version, reason }));
                reload();
              },
            }}
          />
        )}
        {missed && can("appointments.manage") && (
          <Link
            className={`${linkClass} max-w-full`}
            href={`/agendamentos/novo?fromAppointmentId=${a.id}`}
            aria-label={`Agendar de novo · ${label}`}
          >
            Agendar de novo
          </Link>
        )}
        {open && can("appointments.manage") && (
          <>
            {a.date === C.localDateTimeOf(now, timezone).date && (
              <Button
                variant="outline"
                aria-label={variant === "list" ? `Registrar chegada · ${label}` : undefined}
                disabled={action.busy}
                onClick={() => void action.run(() => api.checkIn(a.id, { version: a.version }), reload)}
              >
                Registrar chegada
              </Button>
            )}
            {Date.parse(a.startsAt) < now.getTime() && (
              <Button
                variant="outline"
                aria-label={variant === "list" ? `Registrar falta · ${label}` : undefined}
                disabled={action.busy}
                onClick={() => void action.run(() => api.noShow(a.id, { version: a.version }), reload)}
              >
                Registrar falta
              </Button>
            )}
          </>
        )}
        {(open || missed) && can("appointments.manage") && contact && (
          <Button
            aria-label={variant === "list" ? `Registrar contato · ${label}` : undefined}
            onClick={() => setDialog("contact")}
          >
            Registrar contato
          </Button>
        )}
      </div>
      <AttendActions entry={a} reload={reload} />
      <SupplyError error={action.error} reload={reload} />
      {result && (
        <p role="status" aria-live="polite">
          Novo horário: {date(result.date)} às {result.time}.{" "}
          <Link className={linkClass} href={`/agendamentos/${result.id}`}>
            Ver novo agendamento
          </Link>
        </p>
      )}
      {dialog && (
        <ActionDialog
          kind={dialog}
          appointment={a}
          onClose={() => setDialog(undefined)}
          reload={reload}
          onDone={(newAppointment) => {
            if (dialog === "reschedule" && newAppointment) setResult(newAppointment);
            setDialog(undefined);
            reload();
          }}
        />
      )}
    </div>
  );
}
export function ActionDialog({
  kind,
  appointment: a,
  onClose,
  reload,
  onDone,
}: {
  kind: "cancel" | "reschedule" | "contact";
  appointment: C.Appointment;
  onClose: () => void;
  reload: () => void;
  onDone: (a?: C.AppointmentDetail) => void;
}) {
  const { api, unitId } = useAppointments();
  const schedule = useLoad(
    useCallback(async () => (kind === "reschedule" ? api.schedule(unitId) : null), [api, unitId, kind]),
  );
  const action = useMutation(reload);
  const [choice, setChoice] = useState<SlotChoice>({ startsAt: "" });
  const [reason, setReason] = useState<C.AppointmentCancelRequest["reason"] | "">("");
  const [channel, setChannel] = useState<C.ConsentChannel>("phone_call");
  const [outcome, setOutcome] = useState<C.AppointmentContactOutcome | "">("");
  const title =
    kind === "cancel" ? "Cancelar agendamento" : kind === "reschedule" ? "Remarcar agendamento" : "Registrar contato";
  return (
    <Modal
      title={title}
      onClose={() => {
        if (!action.busy) onClose();
      }}
      description={`${a.patient.name} · ${date(a.date)} às ${a.time}`}
    >
      <form
        method="post"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => {
            if (kind === "cancel" && reason) return api.cancel(a.id, { version: a.version, reason });
            if (kind === "reschedule") return api.reschedule(a.id, { version: a.version, ...choice });
            if (kind === "contact" && outcome) await api.registerContact(a.id, { channel, outcome });
          }, onDone);
        }}
      >
        {kind === "cancel" && (
          <label className="block space-y-2">
            Motivo
            <select
              required
              className={selectClass}
              value={reason}
              onChange={(e) => setReason(e.target.value as typeof reason)}
            >
              <option value="">Selecione o motivo</option>
              {(["patient_request", "unit_request", "other"] as const).map((v) => (
                <option key={v} value={v}>
                  {C.APPOINTMENT_CANCEL_REASON_LABELS[v]}
                </option>
              ))}
            </select>
            <FieldError message={action.fields.reason} />
          </label>
        )}
        {kind === "reschedule" && (
          <>
            <fieldset className="min-w-0 space-y-2">
              <legend>Doses do agendamento</legend>
              {a.items
                .filter((i) => i.status === "open")
                .map((i, index) => (
                  <div key={i.id}>
                    <p>{i.vaccine.name}</p>
                    <AppointmentPackageCoverage item={i} />
                    <FieldError
                      message={action.fields[`items.${index}.entitlementId`] ?? action.fields.entitlementId}
                    />
                  </div>
                ))}
            </fieldset>
            <Loading loading={schedule.loading} error={schedule.error} reload={schedule.reload} />
            {schedule.data && (
              <SlotPicker
                schedule={schedule.data}
                vaccineId={a.items.length === 1 ? a.items[0]?.vaccine.id : undefined}
                value={choice}
                onChange={setChoice}
                error={action.fields.startsAt ?? action.fields.overbookReason}
              />
            )}
          </>
        )}
        {kind === "contact" && (
          <>
            <label className="block space-y-2">
              Canal
              <select
                className={selectClass}
                value={channel}
                onChange={(e) => setChannel(e.target.value as C.ConsentChannel)}
              >
                {C.APPOINTMENT_CONTACT_CHANNELS.map((v) => (
                  <option key={v} value={v}>
                    {C.CONSENT_CHANNEL_LABELS[v]}
                  </option>
                ))}
              </select>
              <FieldError message={action.fields.channel} />
            </label>
            <label className="block space-y-2">
              Resultado
              <select
                required
                className={selectClass}
                value={outcome}
                onChange={(e) => setOutcome(e.target.value as typeof outcome)}
              >
                <option value="">Selecione o resultado</option>
                {(a.status === "no_show"
                  ? C.NO_SHOW_CONTACT_OUTCOMES.map((value) => [value, C.NO_SHOW_CONTACT_OUTCOME_LABELS[value]])
                  : Object.entries(C.APPOINTMENT_CONTACT_OUTCOME_LABELS)
                ).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
              <FieldError message={action.fields.outcome} />
            </label>
          </>
        )}
        <SupplyError error={action.error} reload={reload} />
        {action.error instanceof ProblemError && action.error.code === "appointment.slot_full" && (
          <>
            <h3 className="font-semibold">Próximo horário disponível</h3>
            <NextAvailable unitId={unitId} />
          </>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={action.busy} onClick={onClose}>
            Voltar
          </Button>
          <Button
            type="submit"
            loading={action.busy}
            disabled={kind === "reschedule" ? !choice.startsAt : kind === "cancel" ? !reason : !outcome}
          >
            Confirmar
          </Button>
        </div>
      </form>
    </Modal>
  );
}
