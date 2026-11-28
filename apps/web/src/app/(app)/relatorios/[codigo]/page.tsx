import { notFound, redirect } from "next/navigation";
import { reportCodeBySlug } from "@sl/contracts";
import { ReportPage } from "@/features/reports/report";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Relatório" };
export default async function Page({ params }: { params: Promise<{ codigo: string }> }) {
  const session = await requireSession();
  const code = reportCodeBySlug((await params).codigo);
  if (!code) notFound();
  if (code === "packages") redirect("/pacotes/relatorios");
  if (code === "package-demand") redirect("/pacotes/demanda");
  return (
    <>
      <SessionSync session={session} />
      <ReportPage code={code} />
    </>
  );
}
