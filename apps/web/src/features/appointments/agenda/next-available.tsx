"use client";
import { useCallback } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useAppointments, useLoad, Loading, date, linkClass } from "../shared";
import { newSlotUrl } from "./model";
export function NextAvailable({ unitId, onFitIn }: { unitId: string; onFitIn?: () => void }) {
  const { api } = useAppointments();
  const state = useLoad(useCallback(() => api.nextAvailable({ unitId }), [api, unitId]));
  return (
    <>
      <Loading loading={state.loading} error={state.error} reload={state.reload} />
      {state.data && <NextSuggestions data={state.data} onFitIn={onFitIn} />}
    </>
  );
}
export function NextSuggestions({ data, onFitIn }: { data: C.AppointmentNextAvailable; onFitIn?: () => void }) {
  const { unitId, can } = useAppointments();
  const slot = (s: C.SuggestedSlot, informationOnly = false) => (
    <li key={`${s.unitId}:${s.startsAt}`} className="space-y-2 rounded-lg border p-3">
      <p>
        {C.WEEKDAY_LABELS[C.weekdayOf(s.date)]}, {date(s.date)} às {s.time} · {s.available}{" "}
        {s.available === 1 ? "vaga" : "vagas"} · {s.unitName}
      </p>
      {!informationOnly && s.unitId === unitId && can("appointments.manage") ? (
        <Link className={linkClass} href={newSlotUrl(s.startsAt)}>
          Agendar neste horário
          <span className="sr-only">
            {" "}
            · {date(s.date)} às {s.time}
          </span>
        </Link>
      ) : (
        <p className="text-sm">
          {informationOnly || s.unitId !== unitId
            ? "Para agendar lá, troque a unidade ativa"
            : "Seu perfil permite apenas consultar este horário."}
        </p>
      )}
    </li>
  );
  return (
    <div className="space-y-4">
      {data.first ? (
        <>
          <h3 className="font-semibold">Primeiro horário livre</h3>
          <ul>{slot(data.first)}</ul>
          {data.sameDay.length > 0 && (
            <>
              <h3>Outros horários do mesmo dia</h3>
              <ul className="space-y-2">{data.sameDay.map((s) => slot(s))}</ul>
            </>
          )}
          {data.nextDay && (
            <>
              <h3>Dia seguinte</h3>
              <ul>{slot(data.nextDay)}</ul>
            </>
          )}
        </>
      ) : (
        <p>Sem horário livre até {date(data.searchedUntil)}</p>
      )}
      {data.otherUnits.length > 0 && (
        <>
          <h3>Outras unidades</h3>
          <ul className="space-y-2">{data.otherUnits.map((s) => slot(s, true))}</ul>
        </>
      )}
      {data.openNow && data.unitId === unitId && onFitIn && can("appointments.manage") && (
        <Button onClick={onFitIn}>A unidade está aberta: + Encaixe</Button>
      )}
    </div>
  );
}
