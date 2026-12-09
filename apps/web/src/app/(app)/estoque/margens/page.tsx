import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { MarginSettingsPage } from "@/features/stock/profitability/settings";
export const metadata = { title: "Margens e tributos" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <MarginSettingsPage />
    </>
  );
}
