import type { SessionContext } from "@sl/contracts";

/**
 * (ADR-0065) As unidades da pessoa com a ficha nova e o termo preenchido ligados (`PATIENTS_REDESIGN_UNITS`: ids
 * separados por vírgula, ou `*`). Vazia ou sem configuração, vale a tela anterior, com os mesmos dados. Só no servidor:
 * ao navegador vão apenas ids de unidades da própria sessão.
 */
export function patientRedesignUnits(session: SessionContext): string[] {
  const on = (process.env.PATIENTS_REDESIGN_UNITS ?? "").split(",").map((v) => v.trim());
  return session.units.filter((u) => on.includes("*") || on.includes(u.id)).map((u) => u.id);
}
