import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { RoutinesPage } from "@/features/stock/management/routines";
export const metadata = { title: "Rotinas automáticas" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <RoutinesPage />
    </>
  );
}
