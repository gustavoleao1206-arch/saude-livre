import { ContractsPage } from "@/features/companies/contracts";
import { ContractsWorkspace } from "@/features/companies/redesign/contracts";
import { CompaniesSwitch } from "@/features/companies/redesign/frame";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Contratos" };
export default async function Page() {
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <CompaniesSwitch next={<ContractsWorkspace />} classic={<ContractsPage />} />
    </>
  );
}
