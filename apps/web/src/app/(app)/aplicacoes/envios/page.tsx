import { OfficialRecordsPage } from "@/features/applications/official-records";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Envios ao DataSUS (RNDS)" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <OfficialRecordsPage />
    </>
  );
}
