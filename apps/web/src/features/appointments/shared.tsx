"use client";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { PageHeader } from "@/components/ds/page-header";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ProblemError, problemFieldErrors } from "@/lib/api/problem";
import { createAppointmentsData } from "./data";
export { useLoad, Modal, SupplyError, selectClass } from "@/features/purchases/shared";
export { date, dateTime } from "@/features/applications/shared";
export const linkClass =
  "inline-flex min-h-10 items-center rounded-lg border px-3 py-2 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring";
export function useAppointments() {
  const session = useSession();
  return useMemo(
    () => ({
      session,
      api: createAppointmentsData(session),
      unitId: session.activeUnitId!,
      unit: session.units.find((u) => u.id === session.activeUnitId)!,
      can: (p: C.PermissionCode) => session.permissions.includes(p),
    }),
    [session],
  );
}
export function AppointmentPage({
  title,
  permission = "appointments.read",
  children,
}: {
  title: string;
  permission?: C.PermissionCode;
  children: ReactNode;
}) {
  const { session, unit, can } = useAppointments();
  return (
    <div className="min-w-0 space-y-6 break-words [&_button]:h-auto [&_button]:min-h-10 [&_button]:whitespace-normal">
      <PageHeader
        title={title}
        description={`Agenda na unidade ${unit?.name ?? "ativa"}`}
        breadcrumb={[
          title === "Agenda" ? { label: "Início", href: "/dashboard" } : { label: "Agenda", href: "/agendamentos" },
          { label: title },
        ]}
      />
      {can(permission) && unit ? (
        <div
          key={`${session.tenant.id}:${session.user.id}:${unit.id}:${session.permissions.join()}`}
          className="space-y-5"
        >
          {children}
        </div>
      ) : (
        <p className="surface p-6">
          Você não tem acesso a esta área. Seu papel não permite esta ação na unidade ativa.
        </p>
      )}
    </div>
  );
}
export function Tag({ children }: { children: ReactNode }) {
  return (
    <Badge variant="secondary" className="h-auto max-w-full whitespace-normal">
      {children}
    </Badge>
  );
}
export const confirmationLabels: Record<C.AppointmentConfirmationSource, string> = {
  whatsapp: "WhatsApp",
  phone_call: "Ligação",
  sms: "SMS",
  email: "E-mail",
  in_person: "Presencial",
};
export function useMutation(reload?: () => void) {
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function run<T>(work: () => Promise<T>, done?: (result: T) => void) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const result = await work();
      done?.(result);
    } catch (e) {
      setError(e);
      if (e instanceof ProblemError && e.code === "resource.version_conflict") reload?.();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return {
    error,
    setError,
    busy,
    run,
    fields: {
      ...(error instanceof ProblemError && error.code === "package.expired"
        ? { entitlementId: C.problemCodeInfo(error.code).message }
        : {}),
      ...Object.fromEntries(problemFieldErrors(error).map((e) => [e.path, e.message])),
    } as Record<string, string>,
  };
}
export function FieldError({ message, id }: { message?: string; id?: string }) {
  return message ? (
    <p id={id} role="alert" className="text-sm text-danger">
      {message}
    </p>
  ) : null;
}
export function Back() {
  return (
    <Link href="/agendamentos" className={linkClass}>
      Voltar à agenda
    </Link>
  );
}
export function Loading({ loading, error, reload }: { loading: boolean; error?: unknown; reload: () => void }) {
  return (
    <>
      {loading && <p role="status">Carregando…</p>}
      {!!error && (
        <div role="alert">
          <p>
            {error instanceof ProblemError
              ? C.problemCodeInfo(error.code).message
              : "Não foi possível carregar os dados."}
          </p>
          <Button variant="outline" onClick={reload}>
            Recarregar
          </Button>
        </div>
      )}
    </>
  );
}
export function NoSchedule() {
  const { can } = useAppointments();
  return (
    <div className="surface space-y-4 p-6">
      <h2 className="font-semibold">A unidade ainda não tem grade de agendamento</h2>
      {can("appointments.settings") && (
        <Link className={linkClass} href="/agendamentos/grade">
          Grade da unidade
        </Link>
      )}
    </div>
  );
}

/** Refresh date-dependent actions while the receptionist leaves the agenda open. */
export function useAppointmentClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
