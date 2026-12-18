import { FiscalListPage } from "@/features/fiscal/list";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Notas emitidas" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <FiscalListPage />
    </>
  );
}
