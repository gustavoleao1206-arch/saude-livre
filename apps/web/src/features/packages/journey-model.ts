import * as C from "@sl/contracts";

export type DoseState = "applied" | "scheduled" | "unscheduled" | "expired" | "cancelled" | "review";
export function doseState(d: C.PatientPackageDose): DoseState {
  if (d.application || d.status === "applied")
    return (d.application || d.applicationRestricted) && d.status === "applied" ? "applied" : "review";
  if (d.status === "cancelled") return "cancelled";
  if (d.expired || d.status === "expired") return "expired";
  if (d.scheduled || d.scheduledRestricted) return "scheduled";
  return d.status === "pending" ? "unscheduled" : "review";
}
export function journeyOf(doses: C.PatientPackageDose[]) {
  const byState: Record<DoseState, C.PatientPackageDose[]> = {
    applied: [],
    cancelled: [],
    expired: [],
    scheduled: [],
    unscheduled: [],
    review: [],
  };
  for (const dose of doses) byState[doseState(dose)].push(dose);
  // Só há "próxima" data clínica quando o compromisso está na agenda oficial.
  const next = byState.scheduled
    .filter((d) => d.scheduled)
    .sort((a, b) => a.scheduled!.startsAt.localeCompare(b.scheduled!.startsAt))[0];
  return { ...byState, next, available: byState.scheduled.length + byState.unscheduled.length };
}

export type Progress = Pick<
  C.PackageJourneyRow,
  "applied" | "contracted" | "scheduled" | "unscheduled" | "expired" | "cancelled" | "review"
>;
export function progressText(p: Progress) {
  return [
    p.applied + " de " + p.contracted + (p.contracted === 1 ? " dose aplicada" : " doses aplicadas"),
    p.scheduled && p.scheduled + (p.scheduled === 1 ? " agendada" : " agendadas"),
    p.unscheduled && p.unscheduled + " a agendar",
    p.expired && p.expired + (p.expired === 1 ? " vencida" : " vencidas"),
    p.cancelled && p.cancelled + (p.cancelled === 1 ? " cancelada" : " canceladas"),
    p.review && p.review + " a conferir",
  ]
    .filter(Boolean)
    .join(" · ");
}
