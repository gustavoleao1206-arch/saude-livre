import { AuditPage } from "@/features/admin/audit";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Auditoria" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Valida a sessão nesta página (o layout não roda de novo numa navegação no cliente).
  const session = await requireSession();
  const params = await searchParams;
  const initialFilters = {
    entityType: typeof params.entityType === "string" ? params.entityType : undefined,
    entityId: typeof params.entityId === "string" ? params.entityId : undefined,
  };
  return (
    <>
      <SessionSync session={session} />
      <AuditPage initialFilters={initialFilters} />
    </>
  );
}
