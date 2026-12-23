import type { SessionContext } from "@sl/contracts";

/**
 * (ADR-0068) As unidades da pessoa com a Central de Vacinação ligada (`VACCINATION_CENTER_UNITS`: ids separados por
 * vírgula, ou `*`). Vazia ou sem configuração, `/aplicacoes` continua com a tela e o nome de antes, com os mesmos dados.
 * Só no servidor: ao navegador vão apenas ids de unidades da própria sessão.
 */
export function vaccinationCenterUnits(session: SessionContext): string[] {
  const on = (process.env.VACCINATION_CENTER_UNITS ?? "").split(",").map((v) => v.trim());
  return session.units.filter((u) => on.includes("*") || on.includes(u.id)).map((u) => u.id);
}
