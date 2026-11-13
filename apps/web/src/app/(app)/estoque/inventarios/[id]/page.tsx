import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { InventoryPage } from "@/features/stock/inventories";
export const metadata = { title: "Contagem de inventário" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <InventoryPage id={(await params).id} />
    </>
  );
}
