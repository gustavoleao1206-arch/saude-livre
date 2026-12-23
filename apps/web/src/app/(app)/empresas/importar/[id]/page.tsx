import { ImportReview } from "@/features/companies/redesign/import-review";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Conferir contrato" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  return (
    <>
      <SessionSync session={session} />
      <ImportReview id={id} />
    </>
  );
}
