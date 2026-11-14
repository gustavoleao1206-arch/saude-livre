import { SalesReportsPage } from "@/features/sales/reports";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Relatórios de vendas" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <SalesReportsPage />
    </>
  );
}
