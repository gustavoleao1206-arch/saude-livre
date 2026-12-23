import { OfficialRecordsEntry } from "@/features/official-records/entry";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Envio ao DATASUS" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <OfficialRecordsEntry />
    </>
  );
}
