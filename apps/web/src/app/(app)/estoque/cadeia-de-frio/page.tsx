import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { ColdChainPage } from "@/features/stock/cold-chain";
export const metadata = { title: "Cadeia de frio" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ColdChainPage />
    </>
  );
}
