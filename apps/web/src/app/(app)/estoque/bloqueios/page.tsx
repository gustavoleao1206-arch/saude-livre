import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { BlocksPage } from "@/features/stock/operations";
export const metadata = { title: "Bloqueios de estoque" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <BlocksPage />
    </>
  );
}
