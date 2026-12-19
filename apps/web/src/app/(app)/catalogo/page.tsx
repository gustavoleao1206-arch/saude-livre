import { CatalogPage } from "@/features/catalog/catalog";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Catálogo de vacinas e insumos" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("stock.read") ? <CatalogPage /> : <p>Você não tem acesso a esta área</p>}
    </>
  );
}
