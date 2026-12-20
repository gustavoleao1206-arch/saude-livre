import { FixedAssetsPage } from "@/features/accounting/assets";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Imobilizado" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <FixedAssetsPage />
    </>
  );
}
