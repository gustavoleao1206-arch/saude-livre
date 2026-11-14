import { ApprovalsPage } from "@/features/sales/approvals";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Conferência e aprovações" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ApprovalsPage />
    </>
  );
}
