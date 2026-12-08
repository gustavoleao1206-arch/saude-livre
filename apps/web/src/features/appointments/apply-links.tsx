"use client";
import Link from "next/link";
import type * as C from "@sl/contracts";
import { useAppointments, linkClass } from "./shared";

export function ApplyLinks({ appointment: a }: { appointment: C.Appointment }) {
  const { can } = useAppointments();
  if ((a.status !== "arrived" && a.status !== "in_service") || !can("applications.write")) return null;

  return a.items.map((item) =>
    item.status === "open" && item.entitlementId ? (
      <Link
        key={item.id}
        className={linkClass}
        href={`/aplicacoes?entitlementId=${encodeURIComponent(item.entitlementId)}`}
      >
        Aplicar · {item.vaccine.name}
      </Link>
    ) : null,
  );
}
