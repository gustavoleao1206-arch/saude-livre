import { FinanceDashboardPage } from "@/features/finance/dashboard";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Fluxo de caixa" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <FinanceDashboardPage />
    </>
  );
}
