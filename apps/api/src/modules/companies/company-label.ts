/** Busca por CNPJ: só quando o texto, sem máscara, é um trecho possível de CNPJ. */
export const CNPJ_FRAGMENT = /^[0-9A-Z]{2,14}$/;

/**
 * Rótulo da empresa na auditoria (decisão 32): o CNPJ mascarado, sem a razão social (a de MEI costuma trazer
 * nome e CPF).
 */
export const companyLabel = (cnpj: string): string => {
  const c = cnpj.replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  return `Empresa ••.•••.${c.slice(5, 8)}/${c.slice(8, 12)}-••`;
};
