import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { PendingItemsPage } from "@/features/stock/pending/list";
export const metadata = { title: "Cadastro pendente" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <PendingItemsPage />
    </>
  );
}
