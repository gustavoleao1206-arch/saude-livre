import { TenantExportPage } from "@/features/admin/tenant-export/page";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Exportação da rede" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <TenantExportPage />
    </>
  );
}
