import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { StockDisposalsPage } from "@/features/stock/sanitary/disposals";
export const metadata = { title: "Descartes" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <StockDisposalsPage />
    </>
  );
}
