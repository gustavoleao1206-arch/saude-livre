import { notFound } from "next/navigation";
import { reportCodeBySlug } from "@sl/contracts";
import { ReportPrintPage } from "@/features/reports/print";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Imprimir relatório" };
export default async function Page({ params }: { params: Promise<{ codigo: string }> }) {
  const session = await requireSession();
  const code = reportCodeBySlug((await params).codigo);
  if (!code) notFound();
  return (
    <>
      <SessionSync session={session} />
      <ReportPrintPage code={code} session={session} />
    </>
  );
}
