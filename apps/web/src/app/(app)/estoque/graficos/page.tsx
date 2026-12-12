import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { StockInsightsPage } from "@/features/stock/insights/dashboard";
export const metadata = { title: "Gráficos do estoque" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <StockInsightsPage />
    </>
  );
}
