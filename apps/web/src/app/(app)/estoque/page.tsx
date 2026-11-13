import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { OverviewPage } from "@/features/stock/overview";
export const metadata = { title: "Estoque de vacinas" };
export default async function Page({ searchParams }: { searchParams: Promise<{ lote?: string }> }) {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <OverviewPage lotId={(await searchParams).lote} />
    </>
  );
}
