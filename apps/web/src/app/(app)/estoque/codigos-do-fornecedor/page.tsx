import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { SupplierCodesPage } from "@/features/stock/automation/supplier-codes";
export const metadata = { title: "Códigos do fornecedor" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <SupplierCodesPage />
    </>
  );
}
