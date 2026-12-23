import { OfficialRecordsSettings } from "@/features/official-records/settings";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Configuração do Envio ao DATASUS" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <OfficialRecordsSettings />
    </>
  );
}
