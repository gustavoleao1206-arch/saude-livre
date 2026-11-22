"use client";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useSession } from "@/lib/session/session-provider";
import { createApplicationsData } from "./data";
import { createPatientsData } from "@/features/patients/data";
import { createSalesData } from "@/features/sales/data";
import { problemMessage } from "@/lib/api/problem";
export { Modal } from "@/features/purchases/shared";
export { useLoad, LoadState, selectClass } from "@/features/admin/components/shared";
export function useApplications() {
  const session = useSession();
  return useMemo(
    () => ({
      session,
      api: createApplicationsData(session),
      patients: createPatientsData(session),
      sales: createSalesData(session),
      timezone: session.units.find((u) => u.id === session.activeUnitId)?.timezone ?? "America/Maceio",
    }),
    [session],
  );
}
export const date = (value: string) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`));
export const dateTime = (value: string, timeZone: string) =>
  new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone }).format(new Date(value));
export function ErrorNotice({ error }: { error: unknown }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) ref.current?.focus();
  }, [error]);
  return error ? (
    <p ref={ref} tabIndex={-1} role="alert" className="rounded-lg border border-danger p-3 text-sm text-danger">
      {typeof error === "string" ? error : problemMessage(error)}
    </p>
  ) : null;
}
export function Field({
  label,
  error,
  children,
  id,
}: {
  label: string;
  error?: string;
  children: ReactNode;
  id: string;
}) {
  return (
    <div className="min-w-0 space-y-2">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {children}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
