"use client";
import { redirect } from "next/navigation";
import { UuidSchema } from "@sl/contracts";
import { StockPage } from "./shared";
import { StockDashboard } from "./center/dashboard";
import { useWorkspace } from "./workspace/rollout";
import { StockWorkspacePage } from "./workspace/page";
import { StockHomePage } from "./home/page";
import { useStockLocation } from "./center/url";
export { alertHref } from "./center/alert-href";
export function OverviewPage({ lotId }: { lotId?: string }) {
  const view = useWorkspace();
  const { params } = useStockLocation();
  if (lotId && UuidSchema.safeParse(lotId).success) redirect(`/estoque/lotes?lote=${lotId}`);
  return (
    <StockPage title="Central do estoque">
      {!view.enabled || params.get("painel") === "indicadores" ? (
        <StockDashboard />
      ) : view.redesign ? (
        <StockHomePage />
      ) : (
        <StockWorkspacePage />
      )}
    </StockPage>
  );
}
