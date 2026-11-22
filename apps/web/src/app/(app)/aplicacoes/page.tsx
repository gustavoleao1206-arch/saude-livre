import { ApplicationsPage } from "@/features/applications/queue";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Aplicações" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <ApplicationsPage />
    </>
  );
}
