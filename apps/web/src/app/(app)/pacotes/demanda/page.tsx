import { PackageReportsPage } from "@/features/packages/reports";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Demanda para compras" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <PackageReportsPage demand />
    </>
  );
}
