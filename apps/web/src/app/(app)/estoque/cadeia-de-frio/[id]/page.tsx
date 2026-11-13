import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { ReadingsPage } from "@/features/stock/cold-chain";
export const metadata = { title: "Leituras de temperatura" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ReadingsPage id={(await params).id} />
    </>
  );
}
