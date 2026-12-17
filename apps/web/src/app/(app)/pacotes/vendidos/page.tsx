import { PackageJourneyPage } from "@/features/packages/journey";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";

export const metadata = { title: "Pacotes vendidos" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <PackageJourneyPage />
    </>
  );
}
