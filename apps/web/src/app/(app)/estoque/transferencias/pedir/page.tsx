import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { TransferCreatePage } from "@/features/stock/transfers/create";
export const metadata = { title: "Pedir vacinas" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <TransferCreatePage request />
    </>
  );
}
