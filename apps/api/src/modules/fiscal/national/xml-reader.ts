/*
 * Leitor mínimo de XML para os documentos que VÊM de fora (ADR-0050): as notas e os eventos do Ambiente Nacional. Lê só
 * o que esses documentos usam (elementos, atributos, texto, CDATA, comentário e a declaração) e recusa o resto. Sem DTD:
 * não há entidade externa nem expansão (XXE e "billion laughs" não existem aqui). Os nomes ficam sem o prefixo do
 * namespace. Limites de profundidade e de elementos, porque o texto não é confiável.
 */

export interface XmlElement {
  readonly name: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly XmlElement[];
  /** Texto direto do elemento (sem o dos filhos). */
  readonly text: string;
}

export class XmlReadError extends Error {
  override readonly name = 'XmlReadError';
}

const MAX_DEPTH = 60;
const MAX_ELEMENTS = 20_000;
const NAME = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/;
const ATTRIBUTE = /\s+([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
const ENTITIES: Readonly<Record<string, string>> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

const local = (name: string): string => name.slice(name.indexOf(':') + 1);

function decode(value: string): string {
  return value.replace(/&([^;&\s]{1,10});|&/g, (_, entity: string | undefined) => {
    if (entity === undefined) throw new XmlReadError('entidade inválida');
    const named = Object.hasOwn(ENTITIES, entity) ? ENTITIES[entity] : undefined;
    if (named !== undefined) return named;
    const code = /^#x[0-9a-fA-F]{1,6}$/.test(entity)
      ? Number.parseInt(entity.slice(2), 16)
      : /^#[0-9]{1,7}$/.test(entity)
        ? Number.parseInt(entity.slice(1), 10)
        : Number.NaN;
    // Só caracteres que o XML 1.0 aceita (sem controle, sem metade de par substituto).
    const valid =
      code === 0x9 ||
      code === 0xa ||
      code === 0xd ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0x10ffff);
    if (!valid) throw new XmlReadError('entidade inválida');
    return String.fromCodePoint(code);
  });
}

interface Open {
  readonly raw: string;
  readonly name: string;
  readonly attributes: Record<string, string>;
  readonly children: XmlElement[];
  text: string;
}

/** Lê o documento e devolve a raiz; qualquer desvio do que se espera lança `XmlReadError`. */
export function readXml(source: string): XmlElement {
  const xml = source.startsWith('\uFEFF') ? source.slice(1) : source;
  // Caracteres que o XML 1.0 não aceita (o nulo, aliás, nem o PostgreSQL guarda num texto).
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(xml)) throw new XmlReadError('caractere inválido');
  const stack: Open[] = [];
  let root: XmlElement | null = null;
  let elements = 0;
  let at = 0;

  const addText = (text: string) => {
    const parent = stack.at(-1);
    if (parent) parent.text += text;
    else if (text.trim() !== '') throw new XmlReadError('texto fora da raiz');
  };
  const close = (open: Open) => {
    const element: XmlElement = {
      name: open.name,
      attributes: open.attributes,
      children: open.children,
      text: open.text,
    };
    const parent = stack.at(-1);
    if (parent) parent.children.push(element);
    else if (root) throw new XmlReadError('mais de uma raiz');
    else root = element;
  };
  const skipTo = (mark: string, from: number): number => {
    const end = xml.indexOf(mark, from);
    if (end < 0) throw new XmlReadError('marcação sem fim');
    return end;
  };

  while (at < xml.length) {
    const tag = xml.indexOf('<', at);
    if (tag < 0) {
      addText(decode(xml.slice(at)));
      break;
    }
    if (tag > at) addText(decode(xml.slice(at, tag)));

    if (xml.startsWith('<!--', tag)) {
      at = skipTo('-->', tag + 4) + 3;
    } else if (xml.startsWith('<![CDATA[', tag)) {
      const end = skipTo(']]>', tag + 9);
      addText(xml.slice(tag + 9, end));
      at = end + 3;
    } else if (xml.startsWith('<?', tag)) {
      at = skipTo('?>', tag + 2) + 2;
    } else if (xml.startsWith('<!', tag)) {
      throw new XmlReadError('DTD não é aceita');
    } else if (xml.startsWith('</', tag)) {
      const end = skipTo('>', tag + 2);
      const raw = xml.slice(tag + 2, end).trimEnd();
      const open = stack.pop();
      if (!open || open.raw !== raw) throw new XmlReadError('fechamento fora de ordem');
      close(open);
      at = end + 1;
    } else {
      const nameEnd = tag + 1 + (/[\s/>]/.exec(xml.slice(tag + 1, tag + 260))?.index ?? -1);
      const raw = xml.slice(tag + 1, nameEnd);
      if (nameEnd <= tag || !NAME.test(raw)) throw new XmlReadError('elemento inválido');
      elements += 1;
      if (elements > MAX_ELEMENTS || stack.length >= MAX_DEPTH) throw new XmlReadError('documento grande demais');
      const attributes: Record<string, string> = {};
      ATTRIBUTE.lastIndex = nameEnd;
      let cursor = nameEnd;
      for (let m = ATTRIBUTE.exec(xml); m; m = ATTRIBUTE.exec(xml)) {
        attributes[m[1]!] = decode(m[2] ?? m[3] ?? '');
        cursor = ATTRIBUTE.lastIndex;
      }
      const ending = /^\s*(\/?)>/.exec(xml.slice(cursor, cursor + 200));
      if (!ending) throw new XmlReadError('atributo inválido');
      const open: Open = { raw, name: local(raw), attributes, children: [], text: '' };
      if (ending[1]) close(open);
      else stack.push(open);
      at = cursor + ending[0].length;
    }
  }
  if (stack.length > 0 || !root) throw new XmlReadError('documento incompleto');
  return root;
}

/** O elemento no caminho (`infNFSe/DPS/infDPS`), pelo primeiro filho de cada nome; `null` se faltar algum. */
export function xmlAt(element: XmlElement | null, path: string): XmlElement | null {
  let current = element;
  for (const name of path.split('/')) {
    current = current?.children.find((c) => c.name === name) ?? null;
    if (!current) return null;
  }
  return current;
}

/** O texto no caminho, aparado; `null` se faltar ou estiver vazio. */
export function xmlText(element: XmlElement | null, path: string): string | null {
  const value = xmlAt(element, path)?.text.trim();
  return value ? value : null;
}
