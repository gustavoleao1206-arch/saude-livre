import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { ScheduledReportsPage } from "@/features/stock/management/reports";
export const metadata = { title: "Relatórios programados" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ScheduledReportsPage />
    </>
  );
}
