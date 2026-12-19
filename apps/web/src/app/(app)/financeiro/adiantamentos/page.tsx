import { CustomerAdvancesPage } from "@/features/finance/customer-advances";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Adiantamento de clientes" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <CustomerAdvancesPage />
    </>
  );
}
