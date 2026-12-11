import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { StockLotTracePage } from "@/features/stock/sanitary/reports";
export const metadata = { title: "Rastreio do lote" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <StockLotTracePage lotId={(await params).id} />
    </>
  );
}
