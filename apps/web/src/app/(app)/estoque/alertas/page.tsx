import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { AlertsPage } from "@/features/stock/management/alerts";
export const metadata = { title: "Central de alertas" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <AlertsPage />
    </>
  );
}
