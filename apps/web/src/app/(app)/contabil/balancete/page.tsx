import { TrialBalancePage } from "@/features/accounting/trial-balance";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Balancete" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <TrialBalancePage />
    </>
  );
}
