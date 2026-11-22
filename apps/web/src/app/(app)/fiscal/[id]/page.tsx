import { FiscalDetailPage } from "@/features/fiscal/detail";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Detalhes da nota fiscal" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  return (
    <>
      <SessionSync session={session} />
      <FiscalDetailPage id={id} />
    </>
  );
}
