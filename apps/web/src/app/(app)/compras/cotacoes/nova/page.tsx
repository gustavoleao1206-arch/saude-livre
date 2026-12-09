import { QuoteCreatePage } from "@/features/purchases/quotes/create";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Nova cotação" };
export default async function Page() {
  const session = await requireSession();

  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("purchases.write") ? <QuoteCreatePage /> : <p>Você não tem acesso a esta área</p>}
    </>
  );
}
