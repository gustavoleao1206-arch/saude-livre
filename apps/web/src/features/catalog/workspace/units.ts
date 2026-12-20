import type { SessionContext } from "@sl/contracts";

/**
 * As unidades da pessoa com o catálogo novo ligado (`CATALOG_WORKSPACE_UNITS`: ids separados por vírgula, ou `*`). Só
 * no servidor: ao navegador vão apenas ids de unidades da própria sessão.
 */
export function catalogUnits(session: SessionContext): string[] {
  const configured = (process.env.CATALOG_WORKSPACE_UNITS ?? "").split(",").map((v) => v.trim());
  return session.units.filter((u) => configured.includes("*") || configured.includes(u.id)).map((u) => u.id);
}
