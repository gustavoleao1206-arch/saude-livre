import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { AlertRulesPage } from "@/features/stock/management/rules";
export const metadata = { title: "Regras dos alertas" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <AlertRulesPage />
    </>
  );
}
