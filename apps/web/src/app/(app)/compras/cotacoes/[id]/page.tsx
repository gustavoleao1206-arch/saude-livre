import { QuoteDetailPage } from "@/features/purchases/quotes/detail";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Detalhes da cotação" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("purchases.write") ? (
        <QuoteDetailPage id={id} />
      ) : (
        <p>Você não tem acesso a esta área</p>
      )}
    </>
  );
}
