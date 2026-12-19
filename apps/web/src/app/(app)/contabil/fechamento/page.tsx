import { ClosingPage } from "@/features/accounting/closing";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Fechamento do mês" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ClosingPage />
    </>
  );
}
