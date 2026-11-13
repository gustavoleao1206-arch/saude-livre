import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { ReceiptFormPage } from "@/features/stock/receipt-form";
export const metadata = { title: "Novo recebimento" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ReceiptFormPage />
    </>
  );
}
