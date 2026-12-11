import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { StockRecallReportPage } from "@/features/stock/sanitary/reports";
export const metadata = { title: "Relatório do recolhimento" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <StockRecallReportPage recallId={(await params).id} />
    </>
  );
}
