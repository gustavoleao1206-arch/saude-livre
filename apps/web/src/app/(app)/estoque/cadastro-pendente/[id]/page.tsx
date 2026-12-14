import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { PendingItemPage } from "@/features/stock/pending/detail";
export const metadata = { title: "Cadastro pendente" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <PendingItemPage id={(await params).id} />
    </>
  );
}
