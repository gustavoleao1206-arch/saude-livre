import { redirect } from "next/navigation";
import { CashManagementPage } from "@/features/cash/management";
import { pdvUnits } from "@/features/sales/pdv/units";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Gestão de caixas" };
/** (ADR-0063) Com o PDV desligado na unidade, o endereço guardado leva à conferência de sempre. */
export default async function Page() {
  const session = await requireSession();
  const { permissions, activeUnitId } = session;
  const reviews = permissions.some((p) => p === "sales.approve" || p === "finance.read" || p === "finance.write");
  if (!reviews && permissions.includes("sales.cash.operate")) redirect("/caixa");
  if (!pdvUnits(session).includes(activeUnitId)) redirect("/vendas/aprovacoes");
  return (
    <>
      <SessionSync session={session} />
      <CashManagementPage />
    </>
  );
}
