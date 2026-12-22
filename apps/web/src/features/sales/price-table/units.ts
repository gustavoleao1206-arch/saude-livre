import type { SessionContext } from "@sl/contracts";

/**
 * (ADR-0062) As unidades da pessoa com a tela nova de preços ligada (`PRICES_REDESIGN_UNITS`: ids separados por
 * vírgula, ou `*`). Vazia ou sem configuração, vale a tela anterior, com os mesmos dados. Só no servidor: ao navegador
 * vão apenas ids de unidades da própria sessão.
 */
export function priceRedesignUnits(session: SessionContext): string[] {
  const configured = (process.env.PRICES_REDESIGN_UNITS ?? "").split(",").map((v) => v.trim());
  return session.units.filter((u) => configured.includes("*") || configured.includes(u.id)).map((u) => u.id);
}
