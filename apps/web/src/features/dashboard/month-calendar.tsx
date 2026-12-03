"use client";
import Link from "next/link";
import { useSession } from "@/lib/session/session-provider";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { MonthView } from "@/features/appointments/calendar/month-view";
import { linkClass } from "@/features/appointments/shared";

export function DashboardMonthCalendar() {
  const session = useSession();
  if (!session.permissions.includes("appointments.read")) return null;
  return (
    <Card className="min-w-0 shadow-sm">
      <CardHeader>
        <h2 className="font-semibold">Agenda do mês</h2>
      </CardHeader>
      <CardContent className="space-y-4">
        <MonthView
          key={`${session.tenant.id}:${session.user.id}:${session.activeUnitId}:${session.permissions.join()}`}
        />
        <Link href="/agendamentos?visao=mes" className={linkClass}>
          Abrir a agenda
        </Link>
      </CardContent>
    </Card>
  );
}
