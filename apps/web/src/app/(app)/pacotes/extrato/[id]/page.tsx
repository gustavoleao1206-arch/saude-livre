import { PackageStatementPrintPage } from "@/features/packages/print-statement";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Extrato de pacotes" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  return (
    <>
      <SessionSync session={session} />
      <PackageStatementPrintPage personId={id} />
    </>
  );
}
