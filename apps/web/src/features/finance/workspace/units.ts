import type { SessionContext } from "@sl/contracts";

/**
 * (ADR-0064) As unidades da pessoa com a tela nova do Financeiro (`FINANCE_REDESIGN_UNITS`: ids separados por vírgula, ou
 * `*`). Vazia ou sem configuração, vale a tela anterior, com os mesmos dados. Só no servidor: ao navegador vão apenas ids
 * de unidades da própria sessão.
 */
export function financeRedesignUnits(session: SessionContext): string[] {
  const listed = (process.env.FINANCE_REDESIGN_UNITS ?? "").split(",").map((v) => v.trim());
  return session.units.filter((u) => listed.includes("*") || listed.includes(u.id)).map((u) => u.id);
}
