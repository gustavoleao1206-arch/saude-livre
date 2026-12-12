import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { BlockDetailPage } from "@/features/stock/quality/detail";
export const metadata = { title: "Detalhe do bloqueio" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <BlockDetailPage id={(await params).id} />
    </>
  );
}
