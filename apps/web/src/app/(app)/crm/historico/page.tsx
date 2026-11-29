import { CrmHistoryPage } from "@/features/crm/history";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Histórico de contatos" };
export default async function Page({ searchParams }: { searchParams: Promise<{ personId?: string | string[] }> }) {
  const session = await requireSession();
  const { personId } = await searchParams;
  return (
    <>
      <SessionSync session={session} />
      <CrmHistoryPage personId={personId} />
    </>
  );
}
