/* ADR-0065 (0.87.0): os campos `{{…}}` do termo do pacote e o preenchimento deles. */

/** Campos aceitos no texto do termo. O servidor troca cada um pelo dado da contratação. */
export const PACKAGE_TERM_FIELDS = {
  venda_numero: 'Número da venda',
  data_venda: 'Data da venda',
  razao_social: 'Razão social da unidade contratada',
  unidade: 'Unidade contratada',
  cnpj_unidade: 'CNPJ da unidade contratada',
  endereco_unidade: 'Endereço da unidade',
  contato_unidade: 'Contato da unidade',
  nome_contratante: 'Nome do contratante',
  cpf_contratante: 'CPF do contratante',
  pagador_se_diferente: 'Pagador, se diferente do contratante',
  marca_contratante: 'Marca do devedor: contratante',
  marca_responsavel: 'Marca do devedor: responsável financeiro',
  responsavel_financeiro: 'Responsável financeiro que assume a dívida',
  cpf_responsavel_financeiro: 'CPF do responsável financeiro',
  nome_beneficiario: 'Nome do beneficiário',
  nascimento_beneficiario: 'Nascimento do beneficiário',
  representante_legal: 'Representante legal do beneficiário',
  pacote: 'Pacote contratado',
  unidades_uso: 'Unidades de uso',
  prazo_inicio: 'Início do prazo do pacote',
  prazo_final: 'Data final do pacote',
  total: 'Total do pacote',
  pagamento: 'Forma de pagamento',
  representante_clinica: 'Representante da clínica',
  funcao_representante_clinica: 'Função do representante da clínica',
} as const;
export type PackageTermField = keyof typeof PACKAGE_TERM_FIELDS;

const FIELD = /\{\{\s*([a-zà-ú0-9_]+)\s*\}\}/giu;

/** Campos do texto que o sistema não conhece (o rascunho com um deles é recusado). */
export function unknownTermFields(body: string): string[] {
  const found = [...body.matchAll(FIELD)].map((m) => m[1]!.toLowerCase());
  return [...new Set(found.filter((f) => !Object.hasOwn(PACKAGE_TERM_FIELDS, f)))];
}

/** O texto tem campos a preencher: só a tela da contratação sabe imprimi-lo. */
export const hasTermFields = (body: string): boolean => body.search(FIELD) >= 0;

/** Troca os campos numa passada só: um dado que traga chaves não vira outro campo. */
export const fillTermFields = (body: string, values: Partial<Record<PackageTermField, string>>): string =>
  body.replace(FIELD, (whole, name: string) => {
    const field = name.toLowerCase();
    return Object.hasOwn(PACKAGE_TERM_FIELDS, field) ? (values[field as PackageTermField] ?? '') : whole;
  });
