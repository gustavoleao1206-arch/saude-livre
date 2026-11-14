import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { ReceiptsPage } from "@/features/stock/receipts";
export const metadata = { title: "Recebimentos" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ReceiptsPage />
    </>
  );
}
