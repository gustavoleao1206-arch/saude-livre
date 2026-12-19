import { LossesPage } from "@/features/accounting/losses";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Perdas de vacina" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <LossesPage />
    </>
  );
}
