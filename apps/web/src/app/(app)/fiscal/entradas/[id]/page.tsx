import { NfeDocumentPage } from "@/features/fiscal/nfe-document";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Nota de entrada" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  return (
    <>
      <SessionSync session={session} />
      <NfeDocumentPage id={id} />
    </>
  );
}
