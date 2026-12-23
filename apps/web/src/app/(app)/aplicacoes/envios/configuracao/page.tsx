import { OfficialRecordsSettingsEntry } from "@/features/official-records/matrix/settings-entry";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Configuração do Envio ao DATASUS" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <OfficialRecordsSettingsEntry />
    </>
  );
}
