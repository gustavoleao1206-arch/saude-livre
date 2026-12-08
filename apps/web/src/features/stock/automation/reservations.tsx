"use client";
import Link from "next/link";
import { useCallback } from "react";
import * as C from "@sl/contracts";
import { StockPage, Section, Notice, Filter, SupplyBadge, useLoad, dateTime, dateLabel } from "../shared";
import { AutomationFilters, AutomationState, useAutomationFilters, number, count, focusClass } from "./common";
export function ReservationsPage() {
  return (
    <StockPage title="Reservas">
      <Reservations />
    </StockPage>
  );
}
function Reservations() {
  const filters = useAutomationFilters();
  const { stock, unitId, vaccineId, url, session, timezone } = filters;
  const parsed = C.StockReservationAlertSchema.safeParse(url.params.get("aviso"));
  const alert = parsed.success ? parsed.data : undefined;
  const state = useLoad(
    useCallback(() => stock.reservations({ unitId, vaccineId, alert }), [stock, unitId, vaccineId, alert]),
  );
  const r = state.data;
  return (
    <>
      <Section title="Filtros">
        <AutomationFilters filters={filters} />
        <Filter
          label="Aviso"
          value={alert ?? ""}
          options={{ "": "Todos os avisos", ...C.STOCK_RESERVATION_ALERT_LABELS }}
          onChange={(v) => url.update({ aviso: v })}
        />
      </Section>
      <AutomationState state={state} />
      {r && (
        <>
          <section aria-label="Resumo das reservas" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="surface p-4">
              Reservas ativas<strong className="block text-2xl">{number(r.summary.reservations)}</strong>
            </div>
            <div className="surface p-4">
              Com aviso<strong className="block text-2xl">{number(r.summary.withAlerts)}</strong>
            </div>
            {C.STOCK_RESERVATION_ALERTS.map((code) => (
              <button
                key={code}
                type="button"
                aria-pressed={alert === code}
                className={`surface min-w-0 p-4 text-left ${focusClass} ${alert === code ? "ring-2 ring-primary" : ""}`}
                onClick={() => url.update({ aviso: alert === code ? undefined : code })}
              >
                {C.STOCK_RESERVATION_ALERT_LABELS[code]}{" "}
                <strong className="block text-2xl">{number(r.summary.byAlert[code])}</strong>
              </button>
            ))}
          </section>
          <Section title="Por vacina">
            <div className="grid gap-3 sm:grid-cols-2">
              {r.byVaccine.map((v) => (
                <article key={v.vaccineId} className="rounded-lg border p-4">
                  <h3 className="font-semibold">{v.vaccineName}</h3>
                  <p>
                    Reservadas: {number(v.reserved)} · Nos próximos 7 dias: {number(v.next7Days)} · Disponível (sem
                    reserva): {number(v.available)}
                  </p>
                </article>
              ))}
            </div>
          </Section>
          {!!r.mismatches.length && (
            <Section title="Reservado sem dono">
              <Notice>
                <p>Há uma divergência para o suporte conferir. A reserva não é uma saída física.</p>
                {r.mismatches.map((m) => (
                  <p key={`${m.unitId}:${m.lot.id}`} className="mt-3">
                    Lote {m.lot.lotNumber} em {m.unitName}: o saldo tem{" "}
                    {count(m.balanceReserved, "dose reservada", "doses reservadas")} e a agenda tem{" "}
                    {count(m.activeReservations, "reserva ativa", "reservas ativas")}.{" "}
                    <Link className="underline" href={`/estoque/lotes?lote=${m.lot.id}`}>
                      Ver o lote
                    </Link>
                  </p>
                ))}
              </Notice>
            </Section>
          )}
          <Section title="Reservas ativas">
            <p className="text-sm text-muted-foreground">Remarcar, liberar ou trocar o lote é na agenda.</p>
            {r.truncated && (
              <Notice>Mostrando as {C.STOCK_RESERVATION_ROWS_LIMIT} mais próximas; filtre por vacina ou aviso.</Notice>
            )}
            {!r.rows.length && <p>Nenhuma reserva ativa nesta seleção</p>}
            <div className="grid gap-3 xl:grid-cols-2">
              {r.rows.map((row) => (
                <article
                  key={row.reservationId}
                  className="min-w-0 space-y-2 rounded-lg border p-4 [overflow-wrap:anywhere]"
                >
                  <p className="font-semibold">
                    {dateTime(row.startsAt, session.units.find((u) => u.id === row.unitId)?.timezone ?? timezone)}
                  </p>
                  {r.units.length > 1 && <p>{row.unitName}</p>}
                  <h3>{row.patientName ?? "Paciente"}</h3>
                  <p>
                    {row.lot.product.vaccineName} · Lote {row.lot.lotNumber} · Validade {dateLabel(row.lot.expiresOn)}
                  </p>
                  <p>
                    {C.APPOINTMENT_STATUS_LABELS[row.appointmentStatus as C.AppointmentStatus] ?? row.appointmentStatus}
                  </p>
                  {row.fromPackage && <SupplyBadge>Pacote</SupplyBadge>}
                  <p>{row.ageDays === 0 ? "reservada hoje" : `reservada há ${count(row.ageDays, "dia", "dias")}`}</p>
                  <div className="flex flex-wrap gap-2">
                    {row.alerts.map((a) => (
                      <SupplyBadge key={a} warning>
                        {C.STOCK_RESERVATION_ALERT_LABELS[a]}
                      </SupplyBadge>
                    ))}
                  </div>
                  <Link
                    className={`inline-block py-2 underline ${focusClass}`}
                    href={`/agendamentos/${row.appointmentId}`}
                  >
                    Abrir na agenda
                  </Link>
                </article>
              ))}
            </div>
          </Section>
        </>
      )}
    </>
  );
}
