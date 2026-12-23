import type { SessionContext } from "@sl/contracts";

/**
 * (ADR-0066) As unidades da pessoa com a tela nova do Envio ao DATASUS (`OFFICIAL_RECORDS_REDESIGN_UNITS`: ids separados
 * por vírgula, ou `*`). Vazia ou sem configuração, vale a tela anterior, com os mesmos envios. Não liga envio nenhum. Só
 * no servidor: ao navegador vão apenas ids de unidades da própria sessão.
 */
export function officialRecordUnits(session: SessionContext): string[] {
  const listed = (process.env.OFFICIAL_RECORDS_REDESIGN_UNITS ?? "").split(",").map((v) => v.trim());
  return session.units.filter((u) => listed.includes("*") || listed.includes(u.id)).map((u) => u.id);
}
