/**
 * XML mínimo para os documentos da NFS-e nacional (ADR-0020): sem prefixo de namespace (E1228), em UTF-8 (E1229),
 * sem espaços entre os elementos (o texto assinado é o texto enviado).
 */

export const NFSE_NAMESPACE = 'http://www.sped.fazenda.gov.br/nfse';
export const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>';

/** Filho de um elemento: texto já pronto (`null`/`undefined` = campo ausente) ou subelementos. */
export type XmlNode = string | null | undefined | readonly XmlNode[];

const escapeText = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttribute = (value: string): string => escapeText(value).replace(/"/g, '&quot;');

/** `<tag>texto</tag>`; com `null`, o campo fica de fora (ocorrência 0-1). */
export function leaf(tag: string, value: string | null | undefined): string | null {
  return value === null || value === undefined ? null : `<${tag}>${escapeText(value)}</${tag}>`;
}

/** `<tag atributos>filhos</tag>`; sem filhos presentes, o grupo fica de fora. */
export function group(
  tag: string,
  children: readonly XmlNode[],
  attributes: Record<string, string> = {},
): string | null {
  const body = flatten(children);
  if (body === '' && Object.keys(attributes).length === 0) return null;
  const attrs = Object.entries(attributes)
    .map(([name, value]) => ` ${name}="${escapeAttribute(value)}"`)
    .join('');
  return `<${tag}${attrs}>${body}</${tag}>`;
}

function flatten(nodes: readonly XmlNode[]): string {
  return nodes.map((n) => (n === null || n === undefined ? '' : typeof n === 'string' ? n : flatten(n))).join('');
}

/**
 * Texto livre para o leiaute: sem caracteres de controle (o XML 1.0 não os aceita), espaços em sequência viram um
 * só, e o limite de caracteres do campo. Quebras de linha só quando o campo aceita.
 */
export function cleanText(value: string, max: number, { multiline = false } = {}): string {
  // Caractere de controle vira espaço (o tab separa palavras); a quebra de linha fica só no campo que aceita.
  const noControl = Array.from(value)
    .map((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      if (multiline && (ch === '\n' || ch === '\r')) return ch;
      return code < 0x20 || code === 0x7f ? ' ' : ch;
    })
    .join('');
  const spaced = multiline
    ? noControl
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.replace(/\s+/g, ' ').trim())
        .join('\n')
        .trim()
    : noControl.replace(/\s+/g, ' ').trim();
  return Array.from(spaced).slice(0, max).join('');
}
