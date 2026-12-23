import { CompaniesPage } from "@/features/companies/companies";
import { CompaniesWorkspace } from "@/features/companies/redesign/companies";
import { CompaniesSwitch } from "@/features/companies/redesign/frame";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Empresas e contratos" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <CompaniesSwitch next={<CompaniesWorkspace />} classic={<CompaniesPage />} />
    </>
  );
}
