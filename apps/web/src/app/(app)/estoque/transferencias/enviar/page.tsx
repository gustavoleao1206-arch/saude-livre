import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
import { TransferCreatePage } from "@/features/stock/transfers/create";
export const metadata = { title: "Enviar vacinas e insumos" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const search = await searchParams;
  const initialSearch = new URLSearchParams(
    Object.entries(search).filter(
      ([key, value]) => ["de", "para", "itens", "lotes"].includes(key) && typeof value === "string",
    ) as [string, string][],
  ).toString();
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <TransferCreatePage initialSearch={initialSearch} />
    </>
  );
}
