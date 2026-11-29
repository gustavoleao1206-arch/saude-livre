import { PackagePrintPage } from "@/features/packages/print-term";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Termo do pacote" };
export default async function Page({ params }: { params: Promise<{ id: string; itemId: string }> }) {
  const session = await requireSession();
  const { id, itemId } = await params;
  return (
    <>
      <SessionSync session={session} />
      <PackagePrintPage id={id} itemId={itemId} />
    </>
  );
}
