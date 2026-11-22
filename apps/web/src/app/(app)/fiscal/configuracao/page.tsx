import { FiscalSettingsPage } from "@/features/fiscal/settings";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Configuração fiscal" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <FiscalSettingsPage />
    </>
  );
}
