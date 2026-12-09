import { TransferSuggestionsPage } from "@/features/stock/replenishment/transfers";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Sugestões de transferência" };
export default async function Page() {
  const session = await requireSession();

  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("stock.read") ? (
        <TransferSuggestionsPage />
      ) : (
        <p>Você não tem acesso a esta área</p>
      )}
    </>
  );
}
