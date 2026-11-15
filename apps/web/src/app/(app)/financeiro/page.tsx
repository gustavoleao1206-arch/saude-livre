import { AccountsPage } from "@/features/finance/accounts";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Contas financeiras" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <AccountsPage />
    </>
  );
}
