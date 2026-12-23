import { CompanyDetailPage } from "@/features/companies/companies";
import { CompanyWorkspace } from "@/features/companies/redesign/company";
import { CompaniesSwitch } from "@/features/companies/redesign/frame";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Detalhe da empresa" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  return (
    <>
      <SessionSync session={session} />
      <CompaniesSwitch next={<CompanyWorkspace key={id} id={id} />} classic={<CompanyDetailPage id={id} />} />
    </>
  );
}
