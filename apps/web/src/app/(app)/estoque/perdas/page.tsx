import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { StockLossesPage } from "@/features/stock/sanitary/losses";
export const metadata = { title: "Perdas" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <StockLossesPage />
    </>
  );
}
