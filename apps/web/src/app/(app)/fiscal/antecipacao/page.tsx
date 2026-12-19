import { FiscalAdvanceTaxesPage } from "@/features/fiscal/advance-taxes";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Antecipação de CBS e IBS" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <FiscalAdvanceTaxesPage />
    </>
  );
}
