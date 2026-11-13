import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { ApprovalsPage } from "@/features/stock/operations";
export const metadata = { title: "Aprovações do estoque" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ApprovalsPage />
    </>
  );
}
