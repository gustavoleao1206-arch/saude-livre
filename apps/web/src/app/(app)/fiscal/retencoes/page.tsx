import { FiscalWithholdingsPage } from "@/features/fiscal/withholdings";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Retenções na fonte" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <FiscalWithholdingsPage />
    </>
  );
}
