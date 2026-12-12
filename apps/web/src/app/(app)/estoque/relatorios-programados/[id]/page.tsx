import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { ScheduledReportPage } from "@/features/stock/management/reports";
export const metadata = { title: "Relatório programado" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ScheduledReportPage id={(await params).id} />
    </>
  );
}
