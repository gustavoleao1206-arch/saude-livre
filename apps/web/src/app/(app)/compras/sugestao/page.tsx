import { PurchaseSuggestionsPage } from "@/features/purchases/suggestions/page";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";

export const metadata = { title: "Sugestão de compra" };

export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("purchases.write") ? (
        <PurchaseSuggestionsPage />
      ) : (
        <p>Você não tem acesso a esta área</p>
      )}
    </>
  );
}
