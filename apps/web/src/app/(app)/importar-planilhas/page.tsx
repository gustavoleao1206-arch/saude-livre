import { ImportsPage } from "@/features/admin/imports/imports-page";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";

export const metadata = { title: "Importar planilhas" };

export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ImportsPage session={session} />
    </>
  );
}
