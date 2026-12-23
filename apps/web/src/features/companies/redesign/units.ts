import type { SessionContext } from "@sl/contracts";

/**
 * (ADR-0067) As unidades da pessoa com as telas novas de Empresas e contratos (`COMPANIES_REDESIGN_UNITS`: ids separados
 * por vírgula, ou `*`). Vazia ou sem configuração, valem as telas anteriores, com os mesmos dados. Só no servidor: ao
 * navegador vão apenas ids de unidades da própria sessão.
 */
export function companiesRedesignUnits(session: SessionContext): string[] {
  const listed = (process.env.COMPANIES_REDESIGN_UNITS ?? "").split(",").map((v) => v.trim());
  return session.units.filter((u) => listed.includes("*") || listed.includes(u.id)).map((u) => u.id);
}
