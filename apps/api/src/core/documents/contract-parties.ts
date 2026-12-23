import { isValidCnpj, normalizeCnpj, normalizePhone, UF_CODES } from '@sl/contracts';
import { type ContractText, type Excerpt, maskPersonal, oneLine, withoutPersonal } from './contract-text.js';

/**
 * (ADR-0067) As partes do contrato: quem são, pelo papel que o texto dá a cada uma, e a qualificação delas. Quem é a clínica e quem é
 * a empresa conveniada se decide depois, com os CNPJs da rede: aqui fica só o que está escrito.
 */

export type PartyRoleHint = 'client' | 'provider' | 'payer' | 'intermediary' | null;
export type PartyFieldKey =
  | 'corporateName'
  | 'tradeName'
  | 'stateRegistration'
  | 'municipalRegistration'
  | 'email'
  | 'billingEmail'
  | 'phone'
  | 'contactName'
  | 'postalCode'
  | 'street'
  | 'number'
  | 'complement'
  | 'district'
  | 'city'
  | 'uf'
  | 'representativeName'
  | 'representativeRole';

export interface Found {
  readonly value: string;
  readonly source: Excerpt;
  /** O que a pessoa precisa saber para conferir ("Calculado: 12 meses…"). Pede revisão. */
  readonly note?: string;
  /** O que está impresso, quando não vira o valor do campo. */
  readonly printed?: string;
}

export interface PartyFound {
  readonly cnpj: string | null;
  readonly name: string;
  /** Como o contrato a chama ("CONTRATANTE"). */
  readonly roleText: string | null;
  readonly hint: PartyRoleHint;
  readonly source: Excerpt;
  readonly fields: Partial<Record<PartyFieldKey, Found>>;
}

const ROLE_WORDS =
  'interveniente\\s+pagadora?|interveniente(?:\\s+anuente)?|responsavel\\s+financeir[oa]|pagadora?|contratantes?|contratad[oa]s?|' +
  'conveniad[oa]s?|convenentes?|convenientes?|credenciad[oa]s?|credenciantes?|clientes?|tomadora?|prestadora?(?:\\s+de\\s+servicos?)?|' +
  'fornecedora?|empresa|clinica|parceir[oa]|beneficiaria|matriz|filial';

function hintOf(role: string): PartyRoleHint {
  if (/pagador|responsavel\s+financeir/.test(role)) return 'payer';
  if (/intervenient/.test(role)) return 'intermediary';
  if (/contratante|convenente|conveniente|conveniad|credenciante|cliente|tomador|beneficiaria|empresa/.test(role))
    return 'client';
  if (/contratad|credenciad|prestador|fornecedor|clinica/.test(role)) return 'provider';
  return null;
}

/** "CNPJ" com ou sem pontuação, numérico ou com letras. */
const CNPJ = /(?<![A-Z0-9])[A-Z0-9]{2}\.?[A-Z0-9]{3}\.?[A-Z0-9]{3}\s?\/?\s?[A-Z0-9]{4}\s?-?\s?\d{2}(?!\d)/g;

export interface FoundCnpj {
  readonly cnpj: string;
  readonly start: number;
  readonly end: number;
}
/** Os CNPJs válidos do texto. Sem pontuação, só os 14 dígitos corridos. */
export function cnpjsIn(text: string): FoundCnpj[] {
  return [...text.matchAll(CNPJ)].flatMap((m) => {
    const cnpj = normalizeCnpj(m[0]);
    const plain = !/[./-]/.test(m[0]);
    if ((plain && !/^\d{14}$/.test(m[0])) || !isValidCnpj(cnpj)) return [];
    return [{ cnpj, start: m.index, end: m.index + m[0].length }];
  });
}

/** Onde acaba a qualificação: a primeira cláusula depois das partes. */
function preambleEnd(doc: ContractText): number {
  const first = /(?:^|\n)\s*(?:clausula\s+(?:primeira|1a?o?)\b|1\s*[.)–-]\s*(?:do\s+)?objeto\b|do\s+objeto\b)/.exec(
    doc.folded,
  );
  return Math.min(first?.index ?? doc.text.length, 12_000);
}

interface Segment {
  readonly start: number;
  readonly end: number;
  readonly role: string | null;
}

/** Um pedaço por parte: pelo rótulo ("CONTRATANTE: …") ou pela definição ("doravante denominada CONTRATANTE"). */
function segments(doc: ContractText, end: number): Segment[] {
  const head = doc.folded.slice(0, end);
  const labels = [
    ...head.matchAll(new RegExp(`(?:^|\\n)\\s*(?:(?:pela|a|o)\\s+)?["“']?(${ROLE_WORDS})["”']?\\s*[:–-]\\s`, 'g')),
  ].map((m) => ({ at: m.index, role: m[1]! }));
  if (labels.length >= 2)
    return labels.map((l, i) => ({ start: l.at, end: labels[i + 1]?.at ?? end, role: oneLine(l.role) }));
  const definitions = [
    ...head.matchAll(
      new RegExp(
        `(?:denominad|designad|chamad|intitulad|qualificad|identificad)[oa]s?\\s*,?\\s*(?:(?:simplesmente|apenas|neste\\s+(?:ato|instrumento|contrato)|aqui|como|de|por|a|o|,)\\s*){0,5}["“'(]?\\s*(${ROLE_WORDS})\\b["”')]?`,
        'g',
      ),
    ),
  ].map((m) => ({ end: m.index + m[0].length, role: m[1]! }));
  if (definitions.length === 0)
    return labels.length === 1 ? [{ start: labels[0]!.at, end, role: labels[0]!.role }] : [];
  const out = definitions.map((d, i) => ({
    start: definitions[i - 1]?.end ?? 0,
    end: d.end,
    role: oneLine(d.role),
  }));
  const tail = definitions.at(-1)!.end;
  if (cnpjsIn(doc.text.slice(tail, end)).length > 0) return [...out, { start: tail, end, role: null }];
  return out;
}

const NAME_STOP =
  /,?\s*(?:pessoa\s+(?:juridica|fisica)|brasileir[oa]|portador|cpf|c\.p\.f|\brg\b|cedula\s+de|residente|domiciliad|solteir[oa]|casad[oa]|divorciad|viuv[oa]|nascid[oa]|maior,|inscrit[oa]|sociedade|empresa\s+(?:privada|individual)|com\s+sede|estabelecid|cnpj|c\.n\.p\.j|com\s+registro|entidade|associacao\s+civil|neste\s+ato|situad|localizad|doravante|nome\s+fantasia|\(|\n\s*(?:cnpj|endereco|razao)|\s[-–]\s*cnpj)/;

/** O nome antes da qualificação, sem o rótulo da parte nem "de um lado". */
function nameIn(doc: ContractText, segment: Segment, cnpjAt: number | null): { start: number; end: number } | null {
  const { flat: folded, text } = doc;
  const labelled =
    /(?:razao\s+social|nome\s+empresarial|denominacao(?:\s+social)?|empresa|nome)\s*:\s*/.exec(
      folded.slice(segment.start, segment.end),
    ) ?? null;
  let from = segment.start;
  if (labelled) from += labelled.index + labelled[0].length;
  else {
    const lead = new RegExp(`^[\\s,;.]*(?:(?:(?:pela|a|o)\\s+)?["“']?(?:${ROLE_WORDS})["”']?\\s*[:–-]\\s*)?`).exec(
      folded.slice(from, segment.end),
    );
    from += lead?.[0].length ?? 0;
    // Sem rótulo, o nome vem depois de "de um lado," ou "de outro lado,".
    const before = folded.slice(from, cnpjAt ?? segment.end);
    const side = [
      ...before.matchAll(
        /(?:de|por|do)\s+(?:um|outro)(?:\s+lado)?\s*,?\s*(?:como\s+[a-z]+\s*,\s*)?(?:a\s+(?:empresa\s+)?|o\s+)?/g,
      ),
    ].at(-1);
    if (side) from += side.index + side[0].length;
    else if (segment.start === 0) {
      // O título do contrato fica fora do nome: começa na última linha antes do CNPJ que abre com nome próprio.
      const between = /(?:celebram|entre\s+si|as\s+partes|partes\s+abaixo)[^\n]*\n/.exec(before);
      if (between) from += between.index + between[0].length;
    }
  }
  while (from < segment.end && /[\s,;:.–-]/.test(text[from]!)) from++;
  const limit = Math.min(segment.end, from + 220);
  const stop = NAME_STOP.exec(folded.slice(from, limit));
  let to = from + (stop?.index ?? Math.max(0, folded.slice(from, limit).search(/[\n;]/)));
  while (
    to > from &&
    /[\s,;:.("“–-]/.test(text[to - 1]!) &&
    !/(?:ltda|s\.a|s\/a|me|epp)\.$/.test(folded.slice(from, to))
  )
    to--;
  return to - from >= 3 ? { start: from, end: to } : null;
}

const STREET =
  '(?:rua|r\\.|avenida|av\\.?|travessa|tv\\.?|alameda|al\\.|rodovia|rod\\.|br[- ]?\\d{3}|estrada|est\\.|praca|pca\\.?|largo|quadra|loteamento|conjunto|via|setor|sitio|fazenda|distrito\\s+industrial)';
const UFS = UF_CODES.join('|').toLowerCase();
const STATES: Record<string, string> = {
  acre: 'AC', alagoas: 'AL', amapa: 'AP', amazonas: 'AM', bahia: 'BA', ceara: 'CE', 'distrito federal': 'DF',
  'espirito santo': 'ES', goias: 'GO', maranhao: 'MA', 'mato grosso do sul': 'MS', 'mato grosso': 'MT',
  'minas gerais': 'MG', paraiba: 'PB', parana: 'PR', para: 'PA', pernambuco: 'PE', piaui: 'PI',
  'rio de janeiro': 'RJ', 'rio grande do norte': 'RN', 'rio grande do sul': 'RS', rondonia: 'RO', roraima: 'RR',
  'santa catarina': 'SC', 'sao paulo': 'SP', sergipe: 'SE', tocantins: 'TO',
}; // prettier-ignore

/** O endereço da qualificação, em partes. Só o que está escrito: o que faltar fica em branco. */
function addressIn(doc: ContractText, from: number, to: number, put: Put): void {
  const area = doc.flat.slice(from, to);
  const street = new RegExp(
    `(?<![a-z])${STREET}\\s*[^,;\\n]{2,110}?(?=\\s*(?:,|;|\\n[a-z ]+:|\\bn[o°.]{1,2}\\s*\\d|\\s[-–]\\s|\\bs/n|$))`,
  ).exec(area);
  if (!street) {
    cityIn(doc, from, area, put);
    return;
  }
  const at = from + street.index;
  put('street', at, at + street[0].length);
  // Até o CEP ou o fim da qualificação: o endereço do representante não entra.
  const rest = area.slice(street.index + street[0].length);
  const stop = /(?:,\s*)?(?:neste\s+ato|inscrit|representad|doravante|e-?mail|telefone|portador|brasileir)/.exec(rest);
  const tail = rest.slice(0, Math.min(stop?.index ?? rest.length, 260));
  const base = at + street[0].length;
  const number = /^\s*[,–-]?\s*(?:n(?:umero|[o°.]{1,2})?\s*)?(\d{1,6}(?:-?[a-z](?![a-z]))?|s\/\s?n[o°]?)(?![\d.])/.exec(
    tail,
  );
  if (number) {
    const start = base + number.index + number[0].length - number[1]!.length;
    put('number', start, start + number[1]!.length, (v) => (/^s/i.test(v) ? 'S/N' : v.toUpperCase()));
  }
  const district =
    /\bbairro\s*:?\s*(?:d[aeo]s?\s+)?([^,;\n–]{3,60}?)(?=\s*(?:,|;|\n|[-–]|\bcep\b|\bcidade\b|\bmunicipio\b|$))/.exec(
      tail,
    );
  if (district) {
    const start = base + district.index + district[0].length - district[1]!.length;
    put('district', start, start + district[1]!.length);
  }
  const complement =
    /(?:,|[-–])\s*((?:sala|salas|loja|andar|\d{1,2}o\s+andar|bloco|galpao|conjunto|conj\.?|terreo|apto\.?|edificio|ed\.)[^,;\n–]{0,50}?)(?=\s*(?:,|;|\n|\s[-–]\s|\bbairro\b|$))/.exec(
      tail,
    );
  if (complement) {
    const start = base + complement.index + complement[0].length - complement[1]!.length;
    put('complement', start, start + complement[1]!.length);
  }
  const city = cityIn(doc, base, tail, put);
  // "Rua A, 10, Centro, Maceió/AL": sem a palavra "bairro", é o pedaço entre o número e a cidade.
  if (!district && number && city !== null) {
    const middle = tail.slice(number.index + number[0].length, city);
    const parts = [...middle.matchAll(/[^,;\n–]+?(?=\s*(?:,|;|\n|\s[-–]\s|$))/g)].filter((m) => /[a-z]{3}/.test(m[0]));
    const last = parts
      .filter(
        (m) =>
          !/^\s*(?:[-–]\s*)?(?:sala|loja|andar|bloco|galpao|conj|terreo|apto|ed\b|edificio|cep|na\s|no\s|cidade|municipio)/.test(
            m[0],
          ),
      )
      .at(-1);
    if (last) {
      const text = last[0].replace(/^[\s–-]+/, '');
      const start = base + number.index + number[0].length + last.index + (last[0].length - text.length);
      put('district', start, start + text.length);
    }
  }
}

/** A cidade e a UF ("Maceió/AL", "Maceió, Estado de Alagoas"). Devolve onde a cidade começa no trecho. */
function cityIn(doc: ContractText, base: number, area: string, put: Put): number | null {
  const short = new RegExp(`([a-z][a-z' ]{2,40}?)\\s*(?:/|,|[-–])\\s*(${UFS})(?![a-z])`).exec(area);
  const long = new RegExp(
    `(?:cidade|municipio)\\s+(?:de|do|da)\\s+([a-z][a-z' ]{2,40}?)\\s*,?\\s*(?:no\\s+)?(?:estado\\s+(?:de|do|da)\\s+)(${Object.keys(STATES).join('|')})`,
  ).exec(area);
  const m = long ?? short;
  if (!m) return null;
  const lead =
    /^(?:.*\b(?:cidade|municipio)\s+d[eoa]\s+|.*\b(?:sede|sediada|situada|estabelecida|localizada|endereco)\s+(?:em|na|no)\s+|(?:na|no|em)\s+)/.exec(
      m[1]!,
    )?.[0].length ?? 0;
  const start = m.index + m[0].indexOf(m[1]!) + lead;
  put('city', base + start, base + start + m[1]!.length - lead);
  const ufAt = m.index + m[0].length - m[2]!.length;
  put('uf', base + ufAt, base + ufAt + m[2]!.length, (v, folded) => (STATES[folded] ?? v).toUpperCase());
  return start;
}

type Put = (
  key: PartyFieldKey,
  start: number,
  end: number,
  clean?: (value: string, folded: string) => string | null,
) => void;

const PERSON = "(?:[A-ZÀ-Ý][A-Za-zÀ-ÿ'’]+|[A-ZÀ-Ý]\\.)(?:\\s+(?:d[aeo]s?|e|[A-ZÀ-Ý][A-Za-zÀ-ÿ'’]+|[A-ZÀ-Ý]\\.)){1,7}";
const OFFICE =
  '(?:socio|socia|diretor|diretora|gerente|administrador|administradora|procurador|procuradora|presidente|vice-presidente|representante\\s+legal|coordenador|coordenadora|superintendente|titular)(?:[- ]+[a-z]+(?:\\s+de\\s+[a-z]+)?){0,4}?';

function representativeIn(doc: ContractText, segment: Segment, put: Put): void {
  const area = doc.flat.slice(segment.start, segment.end);
  const by =
    /representad[oa]s?\s*(?:,\s*)?(?:neste\s+ato\s*,?\s*)?(?:na\s+forma\s+[^,]{0,80},\s*)?(?:legalmente\s+)?(?:por|pel[oa])\s*(?:se[u]|sua)?\s*|representante\s+legal\s*:\s*/.exec(
      area,
    );
  if (!by) return;
  const from = segment.start + by.index + by[0].length;
  const near = doc.text.slice(from, Math.min(segment.end, from + 240)).replace(/\n/g, ' ');
  const nearFolded = doc.flat.slice(from, from + near.length);
  const office = new RegExp(`\\b(${OFFICE})(?=\\s*(?:,|;|\\.|\\n|\\(|\\bsr|\\bo\\s|\\ba\\s|$))`).exec(nearFolded);
  const name = [...near.matchAll(new RegExp(`(?<![A-Za-zÀ-ÿ])${PERSON}`, 'g'))].find((m) => {
    const folded = nearFolded.slice(m.index, m.index + m[0].length);
    return !new RegExp(`^(?:${OFFICE}\\b|sr|sra|cpf|rg)`).test(folded);
  });
  if (name) {
    const lead = /^(?:Sr\.?a?|Dr\.?a?)\s+/.exec(name[0])?.[0].length ?? 0;
    put('representativeName', from + name.index + lead, from + name.index + name[0].length);
  }
  if (office) put('representativeRole', from + office.index, from + office.index + office[1]!.length);
}

const NAME_KEYS = new Set<PartyFieldKey>(['corporateName', 'tradeName', 'contactName', 'representativeName']);
const WITHOUT_CPF = 'O nome no PDF traz o CPF da pessoa, que não é copiado. Confira a razão social.';

function detailsOf(
  doc: ContractText,
  segment: Segment,
  name: { start: number; end: number } | null,
): PartyFound['fields'] {
  const fields: Partial<Record<PartyFieldKey, Found>> = {};
  const put: Put = (key, start, end, clean) => {
    if (fields[key]) return;
    const raw = oneLine(doc.text.slice(start, end)).replace(/^[\s,;:–-]+|[\s,;:–-]+$/g, '');
    const value = clean
      ? clean(raw, doc.folded.slice(start, end).trim())
      : NAME_KEYS.has(key)
        ? withoutPersonal(raw)
        : maskPersonal(raw);
    if (value)
      fields[key] = {
        value,
        source: doc.excerpt(start, end),
        ...(key === 'corporateName' && value !== raw ? { note: WITHOUT_CPF } : {}),
      };
  };
  const area = doc.flat.slice(segment.start, segment.end);
  const labelled = (key: PartyFieldKey, pattern: RegExp, clean?: (v: string) => string | null): void => {
    const m = pattern.exec(area);
    if (!m) return;
    const start = segment.start + m.index + m[0].length - m[1]!.length;
    put(key, start, start + m[1]!.length, clean);
  };
  if (name) put('corporateName', name.start, name.end);
  labelled('tradeName', /nome\s+(?:de\s+)?fantasia\s*:?\s*["“']?([^,;\n"”']{2,80})/);
  labelled(
    'stateRegistration',
    /(?:inscricao\s+estadual|insc\.?\s*est\.?|\bi\.?e\.?)\s*(?:n[o°.]*)?\s*:?\s*(?:sob\s+o\s+n[o°.]*\s*)?(isento|\d[\d./-]{4,20}\d)/,
    (v) => v.toUpperCase(),
  );
  labelled(
    'municipalRegistration',
    /(?:inscricao\s+municipal|insc\.?\s*mun\.?|\bi\.?m\.?)\s*(?:n[o°.]*)?\s*:?\s*(?:sob\s+o\s+n[o°.]*\s*)?(\d[\d./-]{2,20}\d)/,
  );
  labelled('postalCode', /\bcep\s*(?:n[o°.]*)?\s*:?\s*(\d{2}\.?\d{3}\s?-?\s?\d{3})(?!\d)/, (v) => v.replace(/\D/g, ''));
  const seat = /(?:com\s+sede|sediad[oa]|estabelecid[oa]|situad[oa]|localizad[oa]|endereco)\b/.exec(area);
  addressIn(doc, segment.start + (seat?.index ?? 0), segment.end, put);
  for (const m of area.matchAll(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/g)) {
    const start = segment.start + m.index;
    const about = area.slice(Math.max(0, m.index - 50), m.index);
    put(/cobranca|fatur|financeir|nota/.test(about) ? 'billingEmail' : 'email', start, start + m[0].length, (v) =>
      v.toLowerCase().replace(/\.$/, ''),
    );
  }
  labelled(
    'phone',
    /(?:telefone|tel\.?|fone|celular|whatsapp|contato)\s*:?\s*(\(?\d{2}\)?\s*9?\s?\d{4}[-. ]?\d{4})(?!\d)/,
    (v) => normalizePhone(v),
  );
  labelled(
    'contactName',
    /(?:contato\s+operacional|pessoa\s+de\s+contato|responsavel\s+pelo\s+contato|aos?\s+cuidados\s+de|contato)\s*:\s*([a-z][a-z' ]{4,60}?)(?=\s*(?:,|;|\n|[-–(]|$))/,
  );
  representativeIn(doc, segment, put);
  return fields;
}

const FIELD_TEXT: Partial<Record<PartyFieldKey, number>> = { street: 200, corporateName: 200, tradeName: 120 };

export function readParties(doc: ContractText): PartyFound[] {
  const end = preambleEnd(doc);
  const cnpjs = cnpjsIn(doc.text.slice(0, end));
  const out: PartyFound[] = [];
  const taken = new Set<string>();
  for (const segment of segments(doc, end)) {
    const own = cnpjs.filter((c) => c.start >= segment.start && c.start < segment.end);
    const name = nameIn(doc, segment, own[0]?.start ?? null);
    const hint = segment.role ? hintOf(segment.role) : null;
    const roleText = segment.role?.toUpperCase() ?? null;
    if (own.length === 0) {
      if (name && hint !== null)
        out.push({
          cnpj: null,
          name: withoutPersonal(doc.text.slice(name.start, name.end)),
          roleText,
          hint,
          source: doc.excerpt(name.start, name.end),
          fields: detailsOf(doc, segment, name),
        });
      continue;
    }
    own.forEach((c, i) => {
      if (taken.has(c.cnpj)) return;
      taken.add(c.cnpj);
      // Matriz e filial da mesma parte: cada CNPJ com o endereço do próprio pedaço.
      const part = {
        ...segment,
        start: i === 0 ? segment.start : own[i - 1]!.end,
        end: own[i + 1]?.start ?? segment.end,
      };
      const partName = i === 0 ? name : null;
      const fields = detailsOf(doc, own.length === 1 ? segment : part, partName ?? (own.length > 1 ? null : name));
      out.push({
        cnpj: c.cnpj,
        name: name ? withoutPersonal(doc.text.slice(name.start, name.end)) : '',
        roleText,
        hint,
        source: doc.excerpt(c.start, c.end),
        fields: trimmed(
          name && !fields.corporateName
            ? {
                ...fields,
                corporateName: {
                  value: withoutPersonal(doc.text.slice(name.start, name.end)),
                  source: doc.excerpt(name.start, name.end),
                },
              }
            : fields,
        ),
      });
    });
  }
  // CNPJ no começo do contrato, sem papel escrito: aparece para a pessoa escolher, nunca é escolhido sozinho.
  for (const c of cnpjs) {
    if (taken.has(c.cnpj)) continue;
    taken.add(c.cnpj);
    out.push({ cnpj: c.cnpj, name: '', roleText: null, hint: null, source: doc.excerpt(c.start, c.end), fields: {} });
  }
  return out;
}

function trimmed(fields: PartyFound['fields']): PartyFound['fields'] {
  return Object.fromEntries(
    Object.entries(fields).map(([key, f]) => [
      key,
      { ...f, value: f.value.slice(0, FIELD_TEXT[key as PartyFieldKey] ?? 120) },
    ]),
  );
}
