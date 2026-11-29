import { RecurringDetailPage } from "@/features/finance/recurring";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Detalhe da despesa fixa" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  return (
    <>
      <SessionSync session={session} />
      <RecurringDetailPage id={id} />
    </>
  );
}
