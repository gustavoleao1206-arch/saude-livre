import { ReconciliationPage } from "@/features/finance/reconciliation";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Conciliação bancária e cartões" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ aba?: string | string[]; conta?: string | string[] }>;
}) {
  const session = await requireSession();
  const { aba, conta } = await searchParams;
  const tab = typeof aba === "string" ? aba : undefined;
  const account = typeof conta === "string" ? conta : undefined;
  return (
    <>
      <SessionSync session={session} />
      <ReconciliationPage key={`${tab}:${account}`} tab={tab} account={account} />
    </>
  );
}
