import { ContractDetailPage } from "@/features/companies/contracts";
import { ContractWorkspace } from "@/features/companies/redesign/contract";
import { CompaniesSwitch } from "@/features/companies/redesign/frame";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Detalhe do contrato" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  return (
    <>
      <SessionSync session={session} />
      <CompaniesSwitch next={<ContractWorkspace key={id} id={id} />} classic={<ContractDetailPage id={id} />} />
    </>
  );
}
