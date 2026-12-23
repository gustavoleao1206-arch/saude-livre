import type { Metadata } from "next";
import { VaccinationCenterEntry } from "@/features/applications/center/center";
import { vaccinationCenterUnits } from "@/features/applications/center/units";
import { getSessionContext, requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";

/** O título acompanha a unidade ativa: a Central nas ligadas, "Aplicações" nas outras (ADR-0068). */
export async function generateMetadata(): Promise<Metadata> {
  const session = await getSessionContext();
  const on = !!session?.activeUnitId && vaccinationCenterUnits(session).includes(session.activeUnitId);
  return { title: on ? "Central de Vacinação" : "Aplicações" };
}
export default async function Page({ searchParams }: { searchParams: Promise<{ entitlementId?: string | string[] }> }) {
  const session = await requireSession();
  const { entitlementId } = await searchParams;
  return (
    <>
      <SessionSync session={session} />
      <VaccinationCenterEntry entitlementId={typeof entitlementId === "string" ? entitlementId : undefined} />
    </>
  );
}
