import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { StockCostsPage } from "@/features/stock/costs/page";
export const metadata = { title: "Custo médio" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <StockCostsPage />
    </>
  );
}
