import { FiscalDistributionPage } from "@/features/fiscal/distribution";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Notas emitidas e recebidas" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <FiscalDistributionPage />
    </>
  );
}
