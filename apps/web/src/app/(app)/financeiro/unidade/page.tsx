import { FinanceSettingsPage } from "@/features/finance/settings";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Configurações da unidade" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <FinanceSettingsPage />
    </>
  );
}
