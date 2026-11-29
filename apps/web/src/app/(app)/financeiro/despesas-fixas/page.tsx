import { RecurringPage } from "@/features/finance/recurring";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Despesas fixas" };
export default async function Page({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const session = await requireSession();
  const { status } = await searchParams;
  return (
    <>
      <SessionSync session={session} />
      <RecurringPage initialStatus={status} />
    </>
  );
}
