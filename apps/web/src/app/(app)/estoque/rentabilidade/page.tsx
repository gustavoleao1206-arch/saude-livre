import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { ProfitabilityPage } from "@/features/stock/profitability/dashboard";
export const metadata = { title: "Rentabilidade" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ProfitabilityPage />
    </>
  );
}
