import { OpeningsPage } from "@/features/finance/openings";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Saldo inicial" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <OpeningsPage />
    </>
  );
}
