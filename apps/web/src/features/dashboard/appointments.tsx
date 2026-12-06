"use client";
import { useCallback, useMemo } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Card, CardContent } from "@/components/ui/card";
import { createAppointmentsData } from "@/features/appointments/data";
import { useLoad } from "@/features/purchases/shared";
import { Loading, linkClass } from "@/features/appointments/shared";
export function DashboardAppointments() {
  const session = useSession();
  if (!session.permissions.includes("appointments.read") || !session.activeUnitId) return null;
  return (
    <AppointmentCards
      key={`${session.tenant.id}:${session.user.id}:${session.activeUnitId}:${session.permissions.join()}`}
    />
  );
}
function AppointmentCards() {
  const session = useSession();
  const api = useMemo(() => createAppointmentsData(session), [session]);
  const unit = session.units.find((u) => u.id === session.activeUnitId)!;
  const today = C.localDateTimeOf(new Date(), unit.timezone).date;
  return (
    <>
      {[
        { label: "Agendamentos de hoje", from: today, to: today },
        { label: "Próximos agendamentos", from: C.addDays(today, 1), to: C.addDays(today, 7) },
      ].map((p) => (
        <AppointmentCard key={p.label} {...p} api={api} unitId={unit.id} />
      ))}
      <OccupancyCard
        api={api}
        unitId={unit.id}
        from={today}
        to={C.addDays(today, 6)}
        canConfigure={session.permissions.includes("appointments.settings")}
      />
    </>
  );
}

function OccupancyCard({
  api,
  unitId,
  from,
  to,
  canConfigure,
}: {
  api: ReturnType<typeof createAppointmentsData>;
  unitId: string;
  from: string;
  to: string;
  canConfigure: boolean;
}) {
  const state = useLoad(useCallback(() => api.occupancy({ unitId, from, to }), [api, unitId, from, to]));
  const number = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
  const rate = (value: number | null) => (value === null ? "—" : `${number.format(value)}%`);
  return (
    <Card className="min-w-0 break-words shadow-sm">
      <CardContent className="space-y-3">
        <h2 className="text-sm font-medium">Ocupação da grade · próximos 7 dias</h2>
        <Loading loading={state.loading} error={state.error} reload={state.reload} />
        {state.data &&
          !state.loading &&
          (state.data.configured ? (
            <div role="status" className="space-y-2">
              <p className="text-2xl font-semibold">{rate(state.data.occupancyRate)}</p>
              <p className="text-sm text-muted-foreground">
                {number.format(state.data.occupied)} de {number.format(state.data.capacity)} vagas
              </p>
              <p className="text-sm">Confirmados: {rate(state.data.confirmationRate)}</p>
            </div>
          ) : (
            <>
              <p>A unidade ainda não tem grade de agendamento</p>
              {canConfigure && (
                <Link href="/agendamentos/grade" className={linkClass}>
                  Grade da unidade
                </Link>
              )}
            </>
          ))}
      </CardContent>
    </Card>
  );
}
function AppointmentCard({
  label,
  from,
  to,
  api,
  unitId,
}: {
  label: string;
  from: string;
  to: string;
  api: ReturnType<typeof createAppointmentsData>;
  unitId: string;
}) {
  const state = useLoad(useCallback(() => api.list({ unitId, from, to }), [api, unitId, from, to]));
  return (
    <Card className="min-w-0 shadow-sm">
      <CardContent className="space-y-3">
        <h2 className="text-sm font-medium">{label}</h2>
        <Loading loading={state.loading} error={state.error} reload={state.reload} />
        {state.data && !state.loading && (
          <p className="text-2xl font-semibold" role="status">
            {state.data.items.filter((a) => C.APPOINTMENT_ACTIVE_STATUSES.includes(a.status)).length}
            <span className="ml-2 text-sm font-normal text-muted-foreground">ativos</span>
          </p>
        )}
        <Link href="/agendamentos" className={linkClass}>
          Ver agenda
        </Link>
      </CardContent>
    </Card>
  );
}
