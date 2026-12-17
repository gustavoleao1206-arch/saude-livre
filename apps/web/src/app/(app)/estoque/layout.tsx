import type { ReactNode } from "react";
import { WorkspaceProvider } from "@/features/stock/workspace/rollout";
import { requireSession } from "@/lib/session/server";

export default async function StockLayout({ children }: { children: ReactNode }) {
  const session = await requireSession();
  const configured = (process.env.STOCK_CENTRAL_UNITS ?? (process.env.NODE_ENV === "development" ? "*" : ""))
    .split(",")
    .map((v) => v.trim());
  // Não entrega IDs de unidades de outras redes ao navegador.
  const enabled = session.units.filter((u) => configured.includes("*") || configured.includes(u.id)).map((u) => u.id);
  return <WorkspaceProvider units={enabled}>{children}</WorkspaceProvider>;
}
