import { AccountsPage } from "@/features/finance/accounts";
import { returnTarget } from "@/features/sales/pdv/return";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Contas e extratos" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Partial<Record<"voltar" | "venda" | "usar", string | string[]>>>;
}) {
  const session = await requireSession();
  const { voltar, venda, usar } = await searchParams;
  return (
    <>
      <SessionSync session={session} />
      <AccountsPage back={returnTarget(voltar, venda, usar)} />
    </>
  );
}
