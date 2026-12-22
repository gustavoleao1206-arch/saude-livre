import { SaleDetailPage } from "@/features/sales/detail";
import { readUsed } from "@/features/sales/pdv/doses";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Detalhes da venda" };
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ acao?: string | string[]; usar?: string | string[] }>;
}) {
  const session = await requireSession();
  const { id } = await params;
  const { acao, usar } = await searchParams;
  return (
    <>
      <SessionSync session={session} />
      <SaleDetailPage
        id={id}
        receive={acao === "receber"}
        used={readUsed(typeof usar === "string" ? usar : undefined)}
      />
    </>
  );
}
