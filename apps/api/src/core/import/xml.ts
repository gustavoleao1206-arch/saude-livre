/**
 * Leitor de XML mínimo e seguro para as partes do XLSX (ADR-0033): marcas de abertura e fechamento, atributos e
 * texto, sem montar árvore. Recusa `<!DOCTYPE` e `<!ENTITY` (nada de entidade externa nem expansão de entidade) e
 * só decodifica as entidades padrão (`&lt;`, `&gt;`, `&amp;`, `&quot;`, `&apos;`) e as numéricas; qualquer outra é
 * erro. Os nomes saem sem o prefixo do namespace (`x:row` e `row` são a mesma marca), como as planilhas geradas por
 * outras ferramentas escrevem. Os erros dizem só o motivo, nunca o conteúdo.
 */

export type XmlErrorReason = 'corrupt' | 'unsafe';

export class XmlError extends Error {
  override readonly name = 'XmlError';
  constructor(readonly reason: XmlErrorReason) {
    super(reason === 'unsafe' ? 'XML com DOCTYPE ou entidade não aceita' : 'XML malformado');
  }
}

export type XmlToken =
  | {
      readonly type: 'open';
      readonly name: string;
      readonly attrs: Readonly<Record<string, string>>;
      readonly selfClosing: boolean;
    }
  | { readonly type: 'close'; readonly name: string }
  | { readonly type: 'text'; readonly text: string };

const NAMED: Readonly<Record<string, string>> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const ATTRIBUTE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const TAG_NAME = /^[^\s/>]+/;

const localName = (name: string): string => {
  const colon = name.indexOf(':');
  return colon === -1 ? name : name.slice(colon + 1);
};

/** Caractere aceito no XML 1.0 (tabulação, quebras de linha e do espaço em diante, sem metade de par substituto). */
const validCodePoint = (cp: number): boolean =>
  cp === 0x9 ||
  cp === 0xa ||
  cp === 0xd ||
  (cp >= 0x20 && cp <= 0xd7ff) ||
  (cp >= 0xe000 && cp <= 0xfffd) ||
  (cp >= 0x10000 && cp <= 0x10ffff);

function entity(name: string): string {
  const named = NAMED[name];
  if (named !== undefined) return named;
  let cp: number;
  if (/^#x[0-9a-f]{1,6}$/i.test(name)) cp = Number.parseInt(name.slice(2), 16);
  else if (/^#\d{1,7}$/.test(name)) cp = Number.parseInt(name.slice(1), 10);
  // Entidade com nome fora das cinco do XML só existe com um DTD: não é aceita.
  else if (/^[A-Za-z_][\w.-]*$/.test(name)) throw new XmlError('unsafe');
  else throw new XmlError('corrupt');
  if (!validCodePoint(cp)) throw new XmlError('corrupt');
  return String.fromCodePoint(cp);
}

/** Texto com as entidades decodificadas (`&` solto é erro, como no XML). */
export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  let out = '';
  let i = 0;
  for (;;) {
    const amp = text.indexOf('&', i);
    if (amp === -1) return out + text.slice(i);
    const semi = text.indexOf(';', amp);
    if (semi === -1 || semi - amp > 12) throw new XmlError('corrupt');
    out += text.slice(i, amp) + entity(text.slice(amp + 1, semi));
    i = semi + 1;
  }
}

/** As marcas e o texto do documento, em ordem. */
export function* xmlTokens(xml: string): Generator<XmlToken> {
  if (/<!(?:DOCTYPE|ENTITY)/i.test(xml)) throw new XmlError('unsafe');
  const n = xml.length;
  let i = 0;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    const textEnd = lt === -1 ? n : lt;
    if (textEnd > i) yield { type: 'text', text: decodeEntities(xml.slice(i, textEnd)) };
    if (lt === -1) return;
    if (xml.startsWith('<!--', lt)) {
      const close = xml.indexOf('-->', lt + 4);
      if (close === -1) throw new XmlError('corrupt');
      i = close + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const close = xml.indexOf(']]>', lt + 9);
      if (close === -1) throw new XmlError('corrupt');
      yield { type: 'text', text: xml.slice(lt + 9, close) };
      i = close + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const close = xml.indexOf('?>', lt + 2);
      if (close === -1) throw new XmlError('corrupt');
      i = close + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) throw new XmlError('unsafe');
    // O fim da marca: o primeiro `>` fora de aspas (o `>` é permitido dentro do valor de um atributo).
    let j = lt + 1;
    let quote = '';
    for (; j < n; j++) {
      const c = xml[j];
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
      else if (c === '<') throw new XmlError('corrupt');
    }
    if (j >= n) throw new XmlError('corrupt');
    const raw = xml.slice(lt + 1, j);
    i = j + 1;
    if (raw.startsWith('/')) {
      const name = raw.slice(1).trim();
      if (!name) throw new XmlError('corrupt');
      yield { type: 'close', name: localName(name) };
      continue;
    }
    const selfClosing = raw.endsWith('/');
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const tag = TAG_NAME.exec(body);
    if (!tag) throw new XmlError('corrupt');
    const attrs: Record<string, string> = {};
    for (const match of body.slice(tag[0].length).matchAll(ATTRIBUTE)) {
      attrs[match[1]!] = decodeEntities(match[2] ?? match[3] ?? '');
    }
    yield { type: 'open', name: localName(tag[0]), attrs, selfClosing };
  }
}

/** Valor de um atributo pelo nome sem prefixo (`r:id` e `id` com prefixo de outro namespace). */
export function attrOf(attrs: Readonly<Record<string, string>>, local: string, prefixed = false): string | undefined {
  for (const [name, value] of Object.entries(attrs)) {
    const colon = name.indexOf(':');
    if (prefixed ? colon !== -1 && name.slice(colon + 1) === local : name === local) return value;
  }
  return undefined;
}
