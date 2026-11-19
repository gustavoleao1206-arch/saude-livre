import { TitlesPage } from "@/features/finance/titles";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "A receber" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <TitlesPage direction="receivable" />
    </>
  );
}
