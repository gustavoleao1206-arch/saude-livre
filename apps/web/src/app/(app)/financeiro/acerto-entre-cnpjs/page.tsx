import { IntercompanyPage } from "@/features/finance/intercompany/page";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Acerto entre CNPJs" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <IntercompanyPage />
    </>
  );
}
