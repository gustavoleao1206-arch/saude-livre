import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { CurrentStockPage } from "@/features/stock/center/current";
export const metadata = { title: "Estoque atual" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <CurrentStockPage />
    </>
  );
}
