import { PurchasesPage } from "@/features/purchases/list";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Pedidos de compra" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("purchases.read") ? <PurchasesPage /> : <p>Você não tem acesso a esta área</p>}
    </>
  );
}
