import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { TransfersPage } from "@/features/stock/transfers/list";
export const metadata = { title: "Transferências entre unidades" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <TransfersPage />
    </>
  );
}
