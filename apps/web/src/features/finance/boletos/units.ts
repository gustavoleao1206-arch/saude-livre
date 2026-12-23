import type { SessionContext } from "@sl/contracts";

/**
 * (ADR-0071) As unidades da pessoa com os boletos vinculados à nota (`BOLETO_LINKING_UNITS`: ids separados por vírgula, ou
 * `*`). Vazia ou sem configuração, "Ler documento" e a conta ficam como antes. Só no servidor: ao navegador vão apenas ids
 * de unidades da própria sessão.
 */
export function boletoLinkingUnits(session: SessionContext): string[] {
  const listed = (process.env.BOLETO_LINKING_UNITS ?? "").split(",").map((v) => v.trim());
  return session.units.filter((u) => listed.includes("*") || listed.includes(u.id)).map((u) => u.id);
}
