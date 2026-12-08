import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { StockLotsPage } from "@/features/stock/center/lots";
export const metadata = { title: "Lotes e vencimentos" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <StockLotsPage />
    </>
  );
}
