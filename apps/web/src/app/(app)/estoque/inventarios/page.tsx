import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { InventoriesPage } from "@/features/stock/inventories";
export const metadata = { title: "Inventários" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <InventoriesPage />
    </>
  );
}
