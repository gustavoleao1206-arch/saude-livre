import { ChartPage } from "@/features/accounting/chart";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Plano de contas" };
export default async function Page({ searchParams }: { searchParams: Promise<{ aba?: string | string[] }> }) {
  const session = await requireSession();
  const { aba } = await searchParams;
  const tab = typeof aba === "string" ? aba : undefined;
  return (
    <>
      <SessionSync session={session} />
      <ChartPage key={tab} tab={tab} />
    </>
  );
}
