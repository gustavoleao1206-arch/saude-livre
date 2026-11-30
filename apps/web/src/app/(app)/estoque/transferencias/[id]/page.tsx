import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { TransferPage } from "@/features/stock/transfers/detail";
export const metadata = { title: "Detalhe da transferência" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <TransferPage id={(await params).id} />
    </>
  );
}
