import { TitlesPage } from "@/features/finance/titles";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "A pagar" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ conferencia?: string; recurringId?: string }>;
}) {
  const session = await requireSession();
  const filters = await searchParams;
  return (
    <>
      <SessionSync session={session} />
      <TitlesPage
        direction="payable"
        pendingReview={filters.conferencia === "pendente"}
        recurringId={filters.recurringId}
      />
    </>
  );
}
