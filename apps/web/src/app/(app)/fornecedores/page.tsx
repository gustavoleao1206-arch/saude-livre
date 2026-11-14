import { SuppliersPage } from "@/features/suppliers/suppliers";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Fornecedores" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("suppliers.read") ? <SuppliersPage /> : <p>Você não tem acesso a esta área</p>}
    </>
  );
}
