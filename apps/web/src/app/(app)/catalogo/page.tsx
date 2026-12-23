import { CatalogEntry } from "@/features/catalog/entry";
import { BackToSends } from "@/features/official-records/back";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Catálogo de vacinas e insumos" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <BackToSends />
      <CatalogEntry />
    </>
  );
}
