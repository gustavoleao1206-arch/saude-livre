import { QuoteListPage } from "@/features/purchases/quotes/list";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Cotações" };
export default async function Page() {
  const session = await requireSession();

  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("purchases.write") ? <QuoteListPage /> : <p>Você não tem acesso a esta área</p>}
    </>
  );
}
