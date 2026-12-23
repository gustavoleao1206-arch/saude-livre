import { cnpjEstablishment, type SessionContext } from "@sl/contracts";

/**
 * (ADR-0075) As unidades da pessoa com a tela da matriz no Envio ao DATASUS. Duas condições juntas: a unidade está em
 * `OFFICIAL_RECORDS_MATRIX_UNITS` (ids separados por vírgula, ou `*`) e é matriz no cadastro, pela mesma regra do selo do
 * menu. Com `*`, a filial continua na tela dela. Vazia, nada muda. Só escolhe a apresentação: não liga envio, não troca
 * credencial nem fila. Roda no servidor, a partir da sessão: ao navegador vão apenas ids de unidades da própria pessoa.
 */
export function officialRecordMatrixUnits(session: SessionContext): string[] {
  const listed = (process.env.OFFICIAL_RECORDS_MATRIX_UNITS ?? "").split(",").map((v) => v.trim());
  return session.units
    .filter((u) => listed.includes("*") || listed.includes(u.id))
    .filter((u) => cnpjEstablishment(u.legalEntityCnpj) === "head_office")
    .map((u) => u.id);
}
