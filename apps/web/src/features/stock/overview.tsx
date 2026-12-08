"use client";
import { redirect } from "next/navigation";
import { UuidSchema } from "@sl/contracts";
import { StockPage } from "./shared";
import { StockDashboard } from "./center/dashboard";
export { alertHref } from "./center/alert-href";
export function OverviewPage({ lotId }: { lotId?: string }) {
  if (lotId && UuidSchema.safeParse(lotId).success) redirect(`/estoque/lotes?lote=${lotId}`);
  return (
    <StockPage title="Central do estoque">
      <StockDashboard />
    </StockPage>
  );
}
