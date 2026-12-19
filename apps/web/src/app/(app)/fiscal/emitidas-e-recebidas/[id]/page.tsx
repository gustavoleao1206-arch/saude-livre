import { DistributionNotePage } from "@/features/fiscal/distribution-note";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Nota do Ambiente Nacional" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  return (
    <>
      <SessionSync session={session} />
      <DistributionNotePage id={id} />
    </>
  );
}
