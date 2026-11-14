import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { ReceiptPage } from "@/features/stock/receipts";
export const metadata = { title: "Detalhes do recebimento" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ReceiptPage id={(await params).id} />
    </>
  );
}
