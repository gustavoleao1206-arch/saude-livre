import { redirect } from "next/navigation";
import { UuidSchema } from "@sl/contracts";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { OverviewPage } from "@/features/stock/overview";
export const metadata = { title: "Estoque de vacinas" };
export default async function Page({ searchParams }: { searchParams: Promise<{ lote?: string }> }) {
  const session = await requireSession();
  const { lote } = await searchParams;
  if (UuidSchema.safeParse(lote).success) redirect(`/estoque/lotes?lote=${lote}`);
  return (
    <>
      <SessionSync session={session} />
      <OverviewPage />
    </>
  );
}
