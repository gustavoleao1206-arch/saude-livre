import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { OutflowsPage } from "@/features/stock/automation/outflows";
export const metadata = { title: "Saídas" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <OutflowsPage />
    </>
  );
}
