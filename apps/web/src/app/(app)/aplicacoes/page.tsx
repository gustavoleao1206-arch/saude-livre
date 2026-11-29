import { ApplicationsPage } from "@/features/applications/queue";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Aplicações" };
export default async function Page({ searchParams }: { searchParams: Promise<{ entitlementId?: string | string[] }> }) {
  const session = await requireSession();
  const { entitlementId } = await searchParams;
  return (
    <>
      <SessionSync session={session} />
      <ApplicationsPage entitlementId={typeof entitlementId === "string" ? entitlementId : undefined} />
    </>
  );
}
