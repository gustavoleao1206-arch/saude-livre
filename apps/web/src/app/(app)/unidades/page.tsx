import { OrganizationPage } from "@/features/admin/organization";
import { BackToSends } from "@/features/official-records/back";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Unidades e CNPJs" };
export default async function Page() {
  // Valida a sessão nesta página (o layout não roda de novo numa navegação no cliente).
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <BackToSends />
      <OrganizationPage />
    </>
  );
}
