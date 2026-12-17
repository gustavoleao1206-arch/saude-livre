import { SaleDetailPage } from "@/features/sales/detail";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Detalhes da venda" };
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ acao?: string | string[] }>;
}) {
  const session = await requireSession();
  const { id } = await params;
  return (
    <>
      <SessionSync session={session} />
      <SaleDetailPage id={id} receive={(await searchParams).acao === "receber"} />
    </>
  );
}
