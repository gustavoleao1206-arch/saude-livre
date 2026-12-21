import {
  centsToMoney,
  maskCpf,
  moneyToCents,
  type Withholding,
  WITHHOLDING_TAXES,
  type WithholdingTax,
} from '@sl/contracts';
import { gunzipBase64 } from './sefin-api.js';
import type { SefinResponse } from './sefin-client.js';
import { readXml, xmlAt, xmlText, type XmlElement } from './xml-reader.js';

/*
 * API de distribuição do ADN para contribuintes (ADR-0050): TUDO o que depende dos nomes dela fica aqui. Fontes: Manual
 * dos Contribuintes das APIs do ADN v1.1 (03/11/2026) e o OpenAPI "API NFS-e - ADN Contribuinte" v1. O servidor falso
 * dos testes usa as mesmas constantes; a PRIMEIRA BUSCA REAL confirma os nomes.
 */

/**
 * GET: até 50 documentos DEPOIS do NSU informado (ele não entra no lote). `cnpjConsulta` vai sempre, com o CNPJ inteiro
 * do estabelecimento: com a mesma raiz do certificado, dispensa procuração.
 */
export const distributionPath = (lastNsu: bigint, cnpj: string): string =>
  `/contribuintes/DFe/${lastNsu}?cnpjConsulta=${encodeURIComponent(cnpj)}&lote=true`;

export const DISTRIBUTION_FIELDS = {
  status: 'StatusProcessamento',
  batch: 'LoteDFe',
  errors: 'Erros',
  errorCode: 'Codigo',
  environment: 'TipoAmbiente',
  nsu: 'NSU',
  accessKey: 'ChaveAcesso',
  documentType: 'TipoDocumento',
  xml: 'ArquivoXml',
  generatedAt: 'DataHoraGeracao',
} as const;
export const DISTRIBUTION_EMPTY = 'NENHUM_DOCUMENTO_LOCALIZADO';
export const DISTRIBUTION_REJECTED = 'REJEICAO';
export const DISTRIBUTION_ENVIRONMENTS = { production: 'PRODUCAO', homologation: 'HOMOLOGACAO' } as const;

/** "Nada depois deste NSU" (E2220, E2230) e chave sem documento (E2240): o fim da fila, não uma falha. */
const EMPTY_CODES: ReadonlySet<string> = new Set(['E2220', 'E2230', 'E2240']);
/** Certificado recusado (E2210 a E2214) ou CNPJ sem autorização (E2243 a E2247): tentar de novo não resolve. */
const BLOCKING_CODES: ReadonlySet<string> = new Set([
  'E2210',
  'E2211',
  'E2212',
  'E2213',
  'E2214',
  'E2243',
  'E2244',
  'E2245',
  'E2246',
  'E2247',
]);

export interface DistributionItem {
  readonly nsu: bigint;
  readonly accessKey: string | null;
  readonly type: string;
  /** XML em GZip e Base64, como veio. */
  readonly payload: string;
  readonly generatedAt: Date | null;
}

export type DistributionReply =
  /** `items` em ordem de NSU, todos depois do pedido; `last` é o maior NSU do lote. */
  | { readonly kind: 'documents'; readonly items: readonly DistributionItem[]; readonly last: bigint }
  | { readonly kind: 'empty' }
  /** Precisa de alguém: o código é do ADN ou nosso, nunca o texto (que pode trazer CNPJ ou CPF). */
  | { readonly kind: 'blocked'; readonly code: string }
  | { readonly kind: 'unavailable'; readonly code: string; readonly retryAfterSeconds: number | null };

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const string = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** `Retry-After` em segundos ou em data HTTP; `null` sem cabeçalho ou ilegível. */
export function retryAfterSeconds(header: string | null | undefined, now: Date): number | null {
  if (!header) return null;
  if (/^\d{1,6}$/.test(header.trim())) return Number(header.trim());
  const at = Date.parse(header);
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - now.getTime()) / 1000));
}

function readItem(raw: unknown): DistributionItem | null {
  const item = record(raw);
  if (!item) return null;
  const nsu = item[DISTRIBUTION_FIELDS.nsu];
  // Em JSON o NSU é um número; acima de 2^53 ele já viria arredondado e não serve de marcador.
  const valid =
    (typeof nsu === 'number' && Number.isSafeInteger(nsu) && nsu > 0) ||
    (typeof nsu === 'string' && /^[0-9]{1,18}$/.test(nsu));
  if (!valid) return null;
  const at = string(item[DISTRIBUTION_FIELDS.generatedAt]);
  const generated = at ? new Date(at) : null;
  return {
    nsu: BigInt(nsu),
    accessKey: string(item[DISTRIBUTION_FIELDS.accessKey]),
    type: string(item[DISTRIBUTION_FIELDS.documentType]) ?? '',
    payload: string(item[DISTRIBUTION_FIELDS.xml]) ?? '',
    generatedAt: generated && !Number.isNaN(generated.getTime()) ? generated : null,
  };
}

/**
 * Interpreta a resposta. Quem decide a falha é o HTTP e a lista de erros, não só o `StatusProcessamento`: já houve recusa
 * com a situação "DOCUMENTOS_LOCALIZADOS". Um lote em que nenhum NSU avança vira falha, para a busca não dar voltas.
 */
export function readDistributionReply(
  res: SefinResponse,
  expected: { readonly after: bigint; readonly environment: 'homologation' | 'production'; readonly now: Date },
): DistributionReply {
  const unavailable = (code: string): DistributionReply => ({
    kind: 'unavailable',
    code,
    retryAfterSeconds: retryAfterSeconds(res.retryAfter, expected.now),
  });
  if (res.status === 429 || res.status >= 500) return unavailable(`http_${res.status}`);
  if (res.status === 401 || res.status === 403 || (res.status >= 495 && res.status <= 496)) {
    return { kind: 'blocked', code: `http_${res.status}` };
  }
  const body = record(res.body);
  const status = string(body?.[DISTRIBUTION_FIELDS.status]);
  if (!body || !status) return unavailable(`http_${res.status}`);

  const rawErrors = body[DISTRIBUTION_FIELDS.errors];
  const codes = (Array.isArray(rawErrors) ? rawErrors : [])
    .map((e) => string(record(e)?.[DISTRIBUTION_FIELDS.errorCode]))
    .filter((c): c is string => c !== null && /^[A-Za-z]{1,5}[0-9]{1,6}$/.test(c));
  const blocking = codes.find((c) => BLOCKING_CODES.has(c));
  if (blocking) return { kind: 'blocked', code: blocking };

  const environment = string(body[DISTRIBUTION_FIELDS.environment]);
  if (environment && environment !== DISTRIBUTION_ENVIRONMENTS[expected.environment]) {
    return { kind: 'blocked', code: 'ambiente_divergente' };
  }
  const failure = codes.find((c) => !EMPTY_CODES.has(c));
  if (failure) return unavailable(failure);
  if (status === DISTRIBUTION_EMPTY || codes.length > 0) return { kind: 'empty' };
  // A recusa pode vir sem nenhum código: não é fim de fila.
  if (res.status !== 200 || status === DISTRIBUTION_REJECTED) return unavailable(`http_${res.status}`);

  const batch = body[DISTRIBUTION_FIELDS.batch];
  if (!Array.isArray(batch) || batch.length === 0) return { kind: 'empty' };
  const items = batch.map(readItem);
  // Um item sem NSU não pode ser guardado nem pulado: a busca para em vez de perder o documento calada.
  if (items.some((i) => i === null)) return unavailable('lote_invalido');
  const fresh = (items as DistributionItem[])
    .filter((i) => i.nsu > expected.after)
    .sort((a, b) => (a.nsu < b.nsu ? -1 : a.nsu > b.nsu ? 1 : 0));
  const last = fresh.at(-1);
  if (!last) return unavailable('lote_sem_avanco');
  return { kind: 'documents', items: fresh, last: last.nsu };
}

// ------------------------------------------------------------------ o documento

export interface DistributedNote {
  readonly kind: 'note';
  readonly xml: string;
  readonly accessKey: string;
  readonly role: 'issued' | 'received' | 'intermediary' | 'other';
  readonly number: string;
  readonly issuedAt: Date;
  /** `AAAA-MM-DD`. */
  readonly competence: string;
  readonly counterparty: {
    readonly kind: 'person' | 'company' | 'foreign' | 'unidentified';
    readonly name: string | null;
    /** CNPJ ou CPF MASCARADO. O CPF inteiro fica só no XML. */
    readonly document: string | null;
  };
  readonly serviceCode: string | null;
  readonly amount: string;
  readonly issAmount: string | null;
  readonly issWithheld: boolean;
  readonly netAmount: string | null;
}
export interface DistributedEvent {
  readonly kind: 'event';
  readonly xml: string;
  readonly accessKey: string;
  readonly code: string | null;
  readonly at: Date;
}
/** Não é nota nem evento (DPS, pedido, cadastro) ou não pôde ser lido: guardado como veio, sem travar a fila. */
export interface UnreadableDocument {
  readonly kind: 'unreadable';
  /** O XML, se abriu; senão, o conteúdo como veio. */
  readonly xml: string;
  readonly accessKey: string | null;
}
export type DistributedDocument = DistributedNote | DistributedEvent | UnreadableDocument;

/**
 * Mais larga que `NFSE_ACCESS_KEY`: na v1.01, os dois padrões do XSD não coincidem com o CNPJ alfanumérico (`TSIdNFSe` e
 * `TSChaveNFSe` põem as letras em posições diferentes), e aqui valem os dois. O fim é o da v1.02, que contém o da v1.01.
 * O banco confere o mesmo formato (`fiscal_distribution_documents_check`).
 */
const KEY = /^\d{6}[0-9A-Z]{17}\d{22}[0-9A-Z]{4}\d$/;
const validKey = (value: string | null | undefined): string | null => (value && KEY.test(value) ? value : null);

const moneyOf = (value: string | null): string | null => {
  const m = value === null ? null : /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(value);
  return m ? `${m[1]}.${(m[2] ?? '').padEnd(2, '0')}` : null;
};
const dateOf = (value: string | null): Date | null => {
  // Sempre com o fuso: sem ele, a data dependeria do relógio do servidor.
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
};
const dayOf = (value: string | null): string | null => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value) ? value : null;
};
const nameOf = (value: string | null): string | null => {
  const name = value?.replace(/\s+/g, ' ').trim().slice(0, 300).trim();
  return name ? name : null;
};

const cnpjOf = (party: XmlElement | null): string | null => {
  const cnpj = xmlText(party, 'CNPJ');
  return cnpj && /^[0-9A-Z]{12}\d{2}$/.test(cnpj) ? cnpj : null;
};

function counterpartyOf(party: XmlElement | null, fallbackName: string | null): DistributedNote['counterparty'] {
  const name = nameOf(xmlText(party, 'xNome')) ?? nameOf(fallbackName);
  const cnpj = cnpjOf(party);
  if (cnpj) return { kind: 'company', name, document: cnpj };
  const cpf = xmlText(party, 'CPF');
  if (cpf && /^\d{11}$/.test(cpf)) return { kind: 'person', name, document: maskCpf(cpf) };
  if (xmlText(party, 'NIF') || xmlText(party, 'cNaoNIF')) return { kind: 'foreign', name, document: null };
  return { kind: 'unidentified', name, document: null };
}

function readNote(root: XmlElement, xml: string, cnpj: string, envelopeKey: string | null): DistributedNote | null {
  const inf = xmlAt(root, 'infNFSe');
  const dps = xmlAt(inf, 'DPS/infDPS');
  const accessKey = validKey(/^NFS(.+)$/.exec(inf?.attributes['Id'] ?? '')?.[1]);
  // A chave do envelope tem de ser a do XML: divergência não é corrigida por nós.
  if (!accessKey || (envelopeKey !== null && envelopeKey !== accessKey)) return null;
  const number = xmlText(inf, 'nNFSe');
  const issuedAt = dateOf(xmlText(inf, 'dhProc')) ?? dateOf(xmlText(dps, 'dhEmi'));
  const amount = moneyOf(xmlText(dps, 'valores/vServPrest/vServ'));
  const competence = dayOf(xmlText(dps, 'dCompet'));
  if (!number || !/^\d{1,13}$/.test(number) || !issuedAt || !amount || !competence) return null;

  const emitter = xmlAt(inf, 'emit');
  const provider = xmlAt(dps, 'prest');
  const taker = xmlAt(dps, 'toma');
  // Com a nota emitida pelo tomador (prestador do exterior), o emitente é o tomador: só o `prest` diz quem prestou.
  const providerCnpj = cnpjOf(provider ?? emitter);
  const role =
    providerCnpj === cnpj
      ? 'issued'
      : cnpjOf(taker) === cnpj
        ? 'received'
        : cnpjOf(xmlAt(dps, 'interm')) === cnpj
          ? 'intermediary'
          : 'other';
  // Na DPS o nome do prestador é opcional; no emitente da nota ele é obrigatório.
  const sameAsEmitter = (cnpjOf(provider) ?? xmlText(provider, 'CPF')) === (cnpjOf(emitter) ?? xmlText(emitter, 'CPF'));
  const serviceCode = xmlText(dps, 'serv/cServ/cTribNac');
  const withheld = xmlText(dps, 'valores/trib/tribMun/tpRetISSQN');
  return {
    kind: 'note',
    xml,
    accessKey,
    role,
    number,
    issuedAt,
    competence,
    counterparty:
      role === 'issued'
        ? counterpartyOf(taker, null)
        : counterpartyOf(provider ?? emitter, sameAsEmitter ? xmlText(emitter, 'xNome') : null),
    serviceCode: serviceCode && /^\d{6}$/.test(serviceCode) ? serviceCode : null,
    amount,
    issAmount: moneyOf(xmlText(inf, 'valores/vISSQN')),
    issWithheld: withheld === '2' || withheld === '3',
    netAmount: moneyOf(xmlText(inf, 'valores/vLiq')),
  };
}

function readEvent(
  root: XmlElement,
  xml: string,
  envelopeKey: string | null,
  fallback: Date | null,
): DistributedEvent | null {
  const inf = xmlAt(root, 'infEvento');
  const request = xmlAt(inf, 'pedRegEvento/infPedReg');
  const accessKey = validKey(xmlText(request, 'chNFSe'));
  if (!accessKey || (envelopeKey !== null && envelopeKey !== accessKey)) return null;
  const code = request?.children.map((c) => /^e(\d{6})$/.exec(c.name)?.[1]).find((c) => c !== undefined) ?? null;
  const at = dateOf(xmlText(inf, 'dhProc')) ?? dateOf(xmlText(request, 'dhEvento')) ?? fallback;
  return at ? { kind: 'event', xml, accessKey, code, at } : null;
}

/** Abre e lê um documento do lote, do ponto de vista do CNPJ consultado. Nunca lança. */
export function readDistributedDocument(item: DistributionItem, cnpj: string): DistributedDocument {
  const envelopeKey = validKey(item.accessKey);
  let xml: string | null = null;
  try {
    xml = gunzipBase64(item.payload);
    const root = readXml(xml);
    const document =
      root.name === 'NFSe'
        ? readNote(root, xml, cnpj, envelopeKey)
        : root.name === 'evento'
          ? readEvent(root, xml, envelopeKey, item.generatedAt)
          : null;
    if (document) return document;
  } catch {
    // Compactação ou XML inválidos: cai no documento ilegível, sem levar o conteúdo ao log.
  }
  return { kind: 'unreadable', xml: xml ?? item.payload, accessKey: envelopeKey };
}

/** A descrição do serviço, lida do XML guardado na hora de mostrar. */
export function serviceDescriptionOf(xml: string): string | null {
  try {
    return xmlText(readXml(xml), 'infNFSe/DPS/infDPS/serv/cServ/xDescServ');
  } catch {
    return null;
  }
}

/** Dia de Brasília (`AAAA-MM-DD`), o do leiaute nacional. */
export const brasiliaDay = (at: Date): string => new Date(at.getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);

/** Lei 10.833/2003, art. 31: o campo `vRetCSLL` soma as contribuições retidas, e estes percentuais separam a soma. */
const CONTRIBUTION_WEIGHTS = { csll: 100n, pis: 65n, cofins: 300n } as const;
type Contribution = keyof typeof CONTRIBUTION_WEIGHTS;
/** `tpRetPisCofins` dos leiautes 1.01 e 1.02: quais contribuições foram retidas. Os códigos 0 a 2 não dizem da CSLL. */
const RETAINED_CONTRIBUTIONS: Readonly<Record<string, readonly Contribution[]>> = {
  '3': ['csll', 'pis', 'cofins'],
  '4': ['pis', 'cofins'],
  '5': ['pis'],
  '6': ['cofins'],
  '7': ['csll', 'cofins'],
  '8': ['csll'],
  '9': ['csll', 'pis'],
};

function splitContributions(total: bigint, code: string | null, serviceCents: bigint): Map<WithholdingTax, bigint> {
  // No código antigo "PIS e Cofins retidos", o percentual da soma mostra se a CSLL veio junto.
  const legacy: readonly Contribution[] =
    code === '1' && total * 100n >= serviceCents * 3n
      ? total * 100n >= serviceCents * 4n
        ? ['csll', 'pis', 'cofins']
        : ['pis', 'cofins']
      : ['csll'];
  const taxes = RETAINED_CONTRIBUTIONS[code ?? ''] ?? legacy;
  const weight = taxes.reduce((sum, t) => sum + CONTRIBUTION_WEIGHTS[t], 0n);
  const parts = new Map<WithholdingTax, bigint>();
  let left = total;
  taxes.forEach((tax, i) => {
    const part = i === taxes.length - 1 ? left : (total * CONTRIBUTION_WEIGHTS[tax] * 2n + weight) / (weight * 2n);
    parts.set(tax, part);
    left -= part;
  });
  return parts;
}

export interface ServiceNotePayable {
  /** O bruto: o que se paga ao prestador mais o que se retém dele. */
  readonly amount: string;
  readonly withholdings: readonly Withholding[];
}

/**
 * A conta da nota recebida (ADR-0054 §13 e ADR-0057 §5): o valor bruto, com as retenções que a nota traz. O que se paga é o
 * líquido; a partir da competência de 2027 a CBS e o IBS são cobrados por fora, e o líquido é o `vTotNF`, que os soma.
 * As retenções que não fecham com o total da nota ficam de fora, e a conta nasce pelo líquido, como antes.
 */
export function serviceNotePayable(
  xml: string,
  note: { readonly competence: string; readonly amount: string; readonly netAmount: string | null },
): ServiceNotePayable {
  const net = note.netAmount ?? note.amount;
  try {
    const inf = xmlAt(readXml(xml), 'infNFSe');
    const total = Number(note.competence.slice(0, 4)) < 2027 ? null : moneyOf(xmlText(inf, 'IBSCBS/totCIBS/vTotNF'));
    const paid = total !== null && Number(total) >= Number(net) ? total : net;
    const dps = xmlAt(inf, 'DPS/infDPS/valores/trib');
    const cents = (value: string | null): bigint => moneyToCents(moneyOf(value) ?? '0');
    const municipal = xmlText(dps, 'tribMun/tpRetISSQN');
    const found = new Map<WithholdingTax, bigint>([
      ['irrf', cents(xmlText(dps, 'tribFed/vRetIRRF'))],
      ['iss', municipal === '2' || municipal === '3' ? cents(xmlText(inf, 'valores/vISSQN')) : 0n],
      ['inss', cents(xmlText(dps, 'tribFed/vRetCP'))],
      ...splitContributions(
        cents(xmlText(dps, 'tribFed/vRetCSLL')),
        xmlText(dps, 'tribFed/piscofins/tpRetPisCofins'),
        moneyToCents(note.amount),
      ),
    ]);
    const retained = [...found.values()].reduce((sum, v) => sum + v, 0n);
    const declared = xmlText(inf, 'valores/vTotalRet');
    const fits =
      declared === null ? moneyToCents(note.amount) - moneyToCents(net) >= retained : cents(declared) === retained;
    if (retained === 0n || !fits) return { amount: paid, withholdings: [] };
    return {
      amount: centsToMoney(moneyToCents(paid) + retained),
      withholdings: WITHHOLDING_TAXES.flatMap((tax) => {
        const value = found.get(tax) ?? 0n;
        return value > 0n ? [{ tax, amount: centsToMoney(value) }] : [];
      }),
    };
  } catch {
    return { amount: net, withholdings: [] };
  }
}

/**
 * A CBS e o IBS destacados na nota e se o prestador é do Simples Nacional ou MEI (ADR-0054 §14). Nulo é o que a nota não traz;
 * nunca lança.
 */
export function serviceNoteTaxes(xml: string): {
  readonly cbs: string | null;
  readonly ibs: string | null;
  readonly simples: boolean;
} {
  try {
    const inf = xmlAt(readXml(xml), 'infNFSe');
    const totals = xmlAt(inf, 'IBSCBS/totCIBS');
    const regime = xmlText(inf, 'DPS/infDPS/prest/regTrib/opSimpNac');
    return {
      cbs: moneyOf(xmlText(totals, 'gCBS/vCBS')),
      ibs: moneyOf(xmlText(totals, 'gIBS/vIBSTot')),
      simples: regime === '2' || regime === '3',
    };
  } catch {
    return { cbs: null, ibs: null, simples: false };
  }
}

/** Eventos que tiram a validade da nota, e a situação que deixam. */
export const CANCELLING_EVENTS: Readonly<Record<string, 'cancelled' | 'substituted'>> = {
  '101101': 'cancelled',
  '105102': 'substituted',
  '105104': 'cancelled',
  '305101': 'cancelled',
};
