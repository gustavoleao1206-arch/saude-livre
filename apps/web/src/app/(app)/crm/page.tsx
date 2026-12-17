import { CrmContactListPage } from "@/features/crm/contact-list";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Lista de contatos" };
export default async function Page({ searchParams }: { searchParams: Promise<{ origem?: string }> }) {
  const packagesOnly = (await searchParams).origem === "pacotes";
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <CrmContactListPage key={String(packagesOnly)} packagesOnly={packagesOnly} />
    </>
  );
}
