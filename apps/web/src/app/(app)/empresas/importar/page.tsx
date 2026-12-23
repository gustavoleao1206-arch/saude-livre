import { ImportStart } from "@/features/companies/redesign/import-start";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Importar contrato em PDF" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ImportStart />
    </>
  );
}
