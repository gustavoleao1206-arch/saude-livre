import { SupplierComparisonPage } from "@/features/purchases/comparison/page";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Comparativo de fornecedores" };
export default async function Page() {
  const session = await requireSession();

  return (
    <>
      <SessionSync session={session} />
      {session.permissions.includes("stock.costs.read") ? (
        <SupplierComparisonPage />
      ) : (
        <p>Você não tem acesso a esta área</p>
      )}
    </>
  );
}
