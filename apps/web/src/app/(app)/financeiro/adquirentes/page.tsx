import { AcquirersPage } from "@/features/finance/acquirers";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Adquirentes e taxas" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <AcquirersPage />
    </>
  );
}
