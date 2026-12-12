import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { StockAuditPage } from "@/features/stock/audit";

export const metadata = { title: "Histórico das movimentações" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <StockAuditPage />
    </>
  );
}
