import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { AbcPage } from "@/features/stock/profitability/abc";
export const metadata = { title: "Curva ABC" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <AbcPage />
    </>
  );
}
