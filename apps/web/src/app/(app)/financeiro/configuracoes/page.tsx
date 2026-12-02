import { IntercompanySettingsCard } from "@/features/finance/intercompany/settings";
import { FinanceConfigurationPage } from "@/features/finance/dashboard";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Configurações financeiras" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <FinanceConfigurationPage />
      <IntercompanySettingsCard />
    </>
  );
}
