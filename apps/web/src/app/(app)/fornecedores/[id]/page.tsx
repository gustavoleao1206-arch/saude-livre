import { SupplierDetailPage } from "@/features/suppliers/suppliers";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Detalhes do fornecedor" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("suppliers.read") ? (
        <SupplierDetailPage id={id} />
      ) : (
        <p>Você não tem acesso a esta área</p>
      )}
    </>
  );
}
