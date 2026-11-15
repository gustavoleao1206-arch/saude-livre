import { TransfersPage } from "@/features/finance/transfers";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Transferências e depósitos" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <TransfersPage />
    </>
  );
}
