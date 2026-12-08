import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { MinimumsPage } from "@/features/stock/operations";
export const metadata = { title: "Mínimo, ideal e máximo" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <MinimumsPage />
    </>
  );
}
