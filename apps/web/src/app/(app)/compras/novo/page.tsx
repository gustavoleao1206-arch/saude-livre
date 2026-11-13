import { PurchaseFormPage } from "@/features/purchases/form";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Novo pedido" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("purchases.write") ? <PurchaseFormPage /> : <p>Você não tem acesso a esta área</p>}
    </>
  );
}
