"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { AppointmentActions } from "./actions";
import { Message } from "./detail";
import {
  AppointmentPage,
  useAppointments,
  useLoad,
  Loading,
  Tag,
  date,
  dateTime,
  selectClass,
  Back,
  linkClass,
} from "./shared";
import Link from "next/link";
export function AppointmentFollowUpPage() {
  return (
    <AppointmentPage title="Pendências da recepção">
      <FollowUp />
    </AppointmentPage>
  );
}
function FollowUp() {
  const { api, unitId, unit } = useAppointments();
  const [reason, setReason] = useState<C.AppointmentFollowUpReason | "">("");
  // Keep the complete response for stable counts while filtering the displayed rows.
  const state = useLoad(useCallback(() => api.followUp({ unitId }), [api, unitId]));
  const rows = state.data?.items.filter((i) => !reason || i.reasons.includes(reason)) ?? [];
  return (
    <>
      <Back />
      <Loading loading={state.loading} error={state.error} reload={state.reload} />
      {state.data && (
        <>
          <p>{C.MESSAGING_MODE_LABELS[state.data.messaging]}</p>
          {state.data.messaging === "simulated" && (
            <p role="status" aria-live="polite" className="rounded-lg bg-warning-soft p-4 text-warning">
              Envio simulado: nenhuma mensagem sai de verdade
            </p>
          )}
          <label className="block space-y-2">
            Motivo da pendência
            <select className={selectClass} value={reason} onChange={(e) => setReason(e.target.value as typeof reason)}>
              <option value="">Todos ({state.data.items.length})</option>
              {Object.entries(C.APPOINTMENT_FOLLOW_UP_REASON_LABELS).map(([v, l]) => (
                <option key={v} value={v}>
                  {l} ({state.data!.items.filter((i) => i.reasons.includes(v as C.AppointmentFollowUpReason)).length})
                </option>
              ))}
            </select>
          </label>
          {!rows.length && (
            <p className="surface p-6">
              {reason ? "Nenhuma pendência com este motivo." : "Nada a resolver de hoje a 7 dias"}
            </p>
          )}
          <ul className="space-y-4">
            {rows.map((i) => (
              <li key={i.appointment.id} className="surface min-w-0 space-y-4 p-4">
                <Link className={linkClass} href={`/agendamentos/${i.appointment.id}`}>
                  {date(i.appointment.date)} às {i.appointment.time} · {i.appointment.patient.name}
                </Link>
                <div className="flex flex-wrap gap-2">
                  {i.reasons.map((r) => (
                    <Tag key={r}>{C.APPOINTMENT_FOLLOW_UP_REASON_LABELS[r]}</Tag>
                  ))}
                </div>
                {i.contact ? (
                  <div className="space-y-2 text-sm">
                    <p>
                      Quem atende: {i.contact.name} ·{" "}
                      {i.contact.relation === "guardian" ? "Responsável legal" : "Própria pessoa"}
                    </p>
                    {i.contact.phones.map((p) => (
                      <p key={p.number}>
                        {p.number}
                        {p.whatsapp ? " · WhatsApp" : ""}
                      </p>
                    ))}
                    {i.contact.whatsappOptedOut && <Tag>Não quer mais mensagens</Tag>}
                  </div>
                ) : (
                  <p>Sem contato disponível. Confira o cadastro e o responsável legal.</p>
                )}
                {i.lastMessage && (
                  <div>
                    <h3 className="font-medium">Última mensagem</h3>
                    <Message message={i.lastMessage} />
                  </div>
                )}
                {i.lastContact && (
                  <p className="text-sm">
                    Último contato: {C.APPOINTMENT_CONTACT_OUTCOME_LABELS[i.lastContact.outcome]} ·{" "}
                    {C.CONSENT_CHANNEL_LABELS[i.lastContact.channel]} · {dateTime(i.lastContact.at, unit.timezone)}
                  </p>
                )}
                <AppointmentActions
                  appointment={i.appointment}
                  timezone={unit.timezone}
                  reload={state.reload}
                  contact={!!i.contact}
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
