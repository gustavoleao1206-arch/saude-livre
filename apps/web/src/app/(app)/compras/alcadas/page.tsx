import { ApprovalLimitsPage } from "@/features/purchases/limits";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Alçadas de aprovação" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      {session.networkPermissions.includes("admin.settings.manage") ? (
        <ApprovalLimitsPage />
      ) : (
        <p>Você não tem acesso a esta área</p>
      )}
    </>
  );
}
