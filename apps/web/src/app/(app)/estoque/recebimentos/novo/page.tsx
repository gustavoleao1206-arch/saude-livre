import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { NewEntryPage } from "@/features/stock/receiving/page";
export const metadata = { title: "Novo recebimento" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <NewEntryPage />
    </>
  );
}
