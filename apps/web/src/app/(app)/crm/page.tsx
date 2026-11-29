import { CrmContactListPage } from "@/features/crm/contact-list";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Lista de contatos" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <CrmContactListPage />
    </>
  );
}
