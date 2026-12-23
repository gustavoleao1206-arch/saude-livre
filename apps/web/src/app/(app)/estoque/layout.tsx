import type { ReactNode } from "react";
import { WorkspaceProvider } from "@/features/stock/workspace/rollout";
import { requireSession } from "@/lib/session/server";

/** As unidades de uma variável de liberação: os ids separados por vírgula, ou `*` para todas. */
const released = (value: string) => value.split(",").map((v) => v.trim());

export default async function StockLayout({ children }: { children: ReactNode }) {
  const session = await requireSession();
  // Não entrega IDs de unidades de outras redes ao navegador.
  const enabled = (configured: string[]) =>
    session.units.filter((u) => configured.includes("*") || configured.includes(u.id)).map((u) => u.id);
  return (
    <WorkspaceProvider
      units={enabled(released(process.env.STOCK_CENTRAL_UNITS ?? (process.env.NODE_ENV === "development" ? "*" : "")))}
      // A tela nova (ADR-0061) só aparece com a variável, também no desenvolvimento.
      redesign={enabled(released(process.env.STOCK_REDESIGN_UNITS ?? ""))}
      // O recebimento novo (ADR-0070) é outra chave, para ligar numa unidade de cada vez.
      receiving={enabled(released(process.env.RECEIVING_REDESIGN_UNITS ?? ""))}
    >
      {children}
    </WorkspaceProvider>
  );
}
