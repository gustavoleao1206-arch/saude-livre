import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { OtherUnitSalesPage } from "@/features/sales/other-unit";
export const metadata = { title: "Receber venda de outra unidade" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <OtherUnitSalesPage />
    </>
  );
}
