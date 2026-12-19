import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { ConsumablesPage } from "@/features/stock/consumables/page";
export const metadata = { title: "Insumos" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ConsumablesPage />
    </>
  );
}
