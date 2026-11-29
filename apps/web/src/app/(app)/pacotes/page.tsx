import { PackageListPage } from "@/features/packages/catalog";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Pacotes de vacinação" };
export default async function Page() {
  const session = await requireSession();

  return (
    <>
      <SessionSync session={session} />
      <PackageListPage />
    </>
  );
}
