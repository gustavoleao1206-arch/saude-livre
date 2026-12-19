import { isValidCnpj, nfeKeyMismatch, normalizeCnpj, normalizeLotNumber, parseNfeAccessKey } from '@sl/contracts';
import { readXml, XmlReadError, type XmlElement } from '../national/xml-reader.js';

/*
 * Leitura da NF-e de entrada no servidor (ADR-0054). O navegador lê o mesmo arquivo só para preencher o formulário; o que
 * vale para imposto e para a conferência é esta leitura. O arquivo vem de fora: nada dele é confiado sem conferir, e as
 * mensagens nunca repetem o que foi lido. Campo ausente vira nulo, nunca zero.
 */

export interface NfeTax {
  readonly code: string | null;
  readonly base: string | null;
  readonly rate: string | null;
  readonly amount: string | null;
}

export interface NfeLot {
  readonly lotNumber: string;
  readonly quantity: string;
  readonly manufacturedOn: string | null;
  readonly expiresOn: string | null;
}

export interface NfeItem {
  readonly itemNumber: number;
  readonly supplierCode: string | null;
  readonly gtin: string | null;
  readonly description: string;
  readonly anvisaCode: string | null;
  readonly ncm: string | null;
  readonly cest: string | null;
  readonly cfop: string | null;
  readonly unit: string;
  readonly quantity: string;
  readonly unitPrice: string;
  readonly productValue: string;
  readonly discount: string;
  readonly freight: string;
  readonly insurance: string;
  readonly other: string;
  readonly icmsSt: string | null;
  readonly icms: NfeTax | null;
  readonly ipi: NfeTax | null;
  readonly pis: NfeTax | null;
  readonly cofins: NfeTax | null;
  readonly ibsCbs: {
    readonly cst: string | null;
    readonly classCode: string | null;
    readonly base: string | null;
    readonly ibsAmount: string | null;
    readonly cbsAmount: string | null;
  } | null;
  readonly lots: readonly NfeLot[];
}

/** Duplicata (`cobr/dup`): o que se paga, e quando. */
export interface NfeInstallment {
  readonly number: string | null;
  readonly dueOn: string | null;
  readonly amount: string;
}

export interface NfeData {
  readonly accessKey: string;
  readonly number: number;
  readonly series: number;
  readonly issuedOn: string;
  readonly operation: string;
  readonly issuer: {
    readonly cnpj: string;
    readonly name: string;
    readonly state: string | null;
    readonly stateRegistration: string | null;
    readonly taxRegime: string | null;
  };
  readonly recipientCnpj: string;
  /** Ambiente da nota: nota de homologação não tem valor fiscal. */
  readonly production: boolean;
  readonly authorizedAt: Date | null;
  readonly total: string;
  readonly totals: {
    readonly products: string;
    readonly discount: string | null;
    readonly freight: string | null;
    readonly insurance: string | null;
    readonly other: string | null;
    readonly icms: string | null;
    readonly icmsSt: string | null;
    readonly ipi: string | null;
    readonly pis: string | null;
    readonly cofins: string | null;
    readonly ibs: string | null;
    readonly cbs: string | null;
  };
  readonly installments: readonly NfeInstallment[];
  readonly items: readonly NfeItem[];
}

/** `invalid`: não é uma NF-e que se possa usar; `not_authorized`: falta a autorização da SEFAZ. */
export class NfeReadError extends Error {
  override readonly name = 'NfeReadError';
  constructor(
    readonly reason: 'invalid' | 'not_authorized',
    message: string,
  ) {
    super(message);
  }
}
const invalid = (message: string) => new NfeReadError('invalid', message);

const MAX_ITEMS = 990;
/** Autorizado o uso da NF-e e autorizado fora do prazo. */
const AUTHORIZED = new Set(['100', '150']);

/** O filho com este nome; a NF-e nunca repete os que lemos aqui, e um repetido poderia esconder outro valor. */
function one(parent: XmlElement | null, name: string): XmlElement | null {
  const found = parent?.children.filter((c) => c.name === name) ?? [];
  if (found.length > 1) throw invalid('O arquivo tem campos fiscais repetidos.');
  return found[0] ?? null;
}
const at = (parent: XmlElement | null, path: string): XmlElement | null =>
  path.split('/').reduce<XmlElement | null>((current, name) => one(current, name), parent);

function field(parent: XmlElement | null, path: string): string | null {
  const element = at(parent, path);
  if (element?.children.length) throw invalid('O arquivo tem um campo fiscal com conteúdo inválido.');
  const value = element?.text.replace(/\s+/g, ' ').trim();
  return value ? value : null;
}
/** Texto livre do emitente, cortado no que o banco aceita. */
const words = (parent: XmlElement | null, path: string, max: number): string | null =>
  field(parent, path)?.slice(0, max).trim() || null;
const matching = (parent: XmlElement | null, path: string, pattern: RegExp): string | null => {
  const value = field(parent, path);
  return value && pattern.test(value) ? value : null;
};

/** Número do XML com até `places` casas, sempre com todas elas; nulo quando ausente. */
function decimal(parent: XmlElement | null, path: string, digits: number, places: number): string | null {
  const value = field(parent, path);
  if (value === null) return null;
  const m = new RegExp(`^(\\d{1,${String(digits)}})(?:\\.(\\d{1,${String(places)}}))?$`).exec(value);
  if (!m) throw invalid('O arquivo tem um valor numérico inválido.');
  return `${m[1]!.replace(/^0+(?=\d)/, '')}.${(m[2] ?? '').padEnd(places, '0')}`;
}
const money = (parent: XmlElement | null, path: string) => decimal(parent, path, 12, 2);
const rate = (parent: XmlElement | null, path: string) => decimal(parent, path, 3, 4);

/** "AAAA-MM-DD", também no começo de uma data com hora; nulo quando não é um dia que existe. */
function day(value: string | null): string | null {
  const text = value?.slice(0, 10) ?? '';
  if (!/^(19|20)\d{2}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text ? text : null;
}

/** O grupo de um imposto: o filho é a variante da situação tributária (`ICMS00`, `PISAliq`, `IPITrib`…). */
function taxOf(imposto: XmlElement | null, group: string, base: string, percent: string, value: string): NfeTax | null {
  const variants = one(imposto, group)?.children.filter((c) => c.children.length > 0) ?? [];
  if (variants.length > 1) throw invalid('O arquivo tem campos fiscais repetidos.');
  const variant = variants[0] ?? null;
  if (!variant) return null;
  const tax = {
    code: matching(variant, 'CST', /^\d{2,3}$/) ?? matching(variant, 'CSOSN', /^\d{3}$/),
    base: money(variant, base),
    rate: rate(variant, percent),
    amount: money(variant, value),
  };
  return Object.values(tax).some((v) => v !== null) ? tax : null;
}

function itemOf(det: XmlElement, seen: Set<number>): NfeItem {
  const number = det.attributes['nItem'] ?? '';
  const itemNumber = /^\d{1,4}$/.test(number) ? Number(number) : 0;
  if (itemNumber < 1 || seen.has(itemNumber))
    throw invalid('O arquivo tem a numeração dos itens inválida ou repetida.');
  seen.add(itemNumber);
  const prod = one(det, 'prod');
  const imposto = one(det, 'imposto');
  const quantity = decimal(prod, 'qCom', 11, 4);
  const productValue = money(prod, 'vProd');
  const unitPrice = decimal(prod, 'vUnCom', 11, 10);
  const description = words(prod, 'xProd', 500);
  const unit = words(prod, 'uCom', 10);
  if (!quantity || /^0\.0+$/.test(quantity) || !productValue || !unitPrice || !description || !unit)
    throw invalid(`O item ${String(itemNumber)} está sem descrição, unidade, quantidade ou valor.`);
  const icmsGroup = one(imposto, 'ICMS')?.children.find((c) => c.children.length > 0) ?? null;
  const ibsCbs = one(imposto, 'IBSCBS');
  // O IPI tem campos soltos (`cEnq`) ao lado da variante, e só `IPITrib` traz valores.
  const ipi = taxOf(imposto, 'IPI', 'vBC', 'pIPI', 'vIPI');
  return {
    itemNumber,
    supplierCode: matching(prod, 'cProd', /^.{1,60}$/),
    gtin: matching(prod, 'cEAN', /^(\d{8}|\d{12,14})$/) ?? matching(prod, 'cEANTrib', /^(\d{8}|\d{12,14})$/),
    description,
    anvisaCode: matching(one(prod, 'med'), 'cProdANVISA', /^.{1,20}$/),
    ncm: matching(prod, 'NCM', /^\d{8}$/),
    cest: matching(prod, 'CEST', /^\d{7}$/),
    cfop: matching(prod, 'CFOP', /^\d{4}$/),
    unit,
    quantity,
    unitPrice,
    productValue,
    discount: money(prod, 'vDesc') ?? '0.00',
    freight: money(prod, 'vFrete') ?? '0.00',
    insurance: money(prod, 'vSeg') ?? '0.00',
    other: money(prod, 'vOutro') ?? '0.00',
    icmsSt: money(icmsGroup, 'vICMSST'),
    icms: taxOf(imposto, 'ICMS', 'vBC', 'pICMS', 'vICMS'),
    ipi,
    pis: taxOf(imposto, 'PIS', 'vBC', 'pPIS', 'vPIS'),
    cofins: taxOf(imposto, 'COFINS', 'vBC', 'pCOFINS', 'vCOFINS'),
    ibsCbs: ibsCbs && {
      cst: matching(ibsCbs, 'CST', /^\d{3}$/),
      classCode: matching(ibsCbs, 'cClassTrib', /^\d{6}$/),
      base: money(ibsCbs, 'gIBSCBS/vBC'),
      ibsAmount: money(ibsCbs, 'gIBSCBS/vIBS'),
      cbsAmount: money(ibsCbs, 'gIBSCBS/gCBS/vCBS'),
    },
    lots: (prod?.children.filter((c) => c.name === 'rastro') ?? []).map((rastro) => {
      const lotNumber = normalizeLotNumber(field(rastro, 'nLote') ?? '').slice(0, 60);
      const lotQuantity = decimal(rastro, 'qLote', 11, 4);
      if (!lotNumber || !lotQuantity)
        throw invalid(`O item ${String(itemNumber)} tem um lote sem número ou quantidade.`);
      return {
        lotNumber,
        quantity: lotQuantity,
        manufacturedOn: day(field(rastro, 'dFab')),
        expiresOn: day(field(rastro, 'dVal')),
      };
    }),
  };
}

/** O texto do arquivo: UTF-8 ou, nos emissores antigos, o conjunto de caracteres da Europa Ocidental. */
export function nfeText(file: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(file);
  } catch {
    return new TextDecoder('windows-1252').decode(file);
  }
}

/** Lê e confere o arquivo de uma NF-e autorizada; qualquer desvio lança `NfeReadError`, com mensagem para a pessoa. */
export function readNfe(file: Uint8Array): NfeData {
  let root: XmlElement;
  try {
    root = readXml(nfeText(file));
  } catch (error) {
    if (error instanceof XmlReadError) throw invalid('O arquivo não é um XML válido.');
    throw error;
  }
  const note = root.name === 'nfeProc' ? one(root, 'NFe') : root;
  const inf = note?.name === 'NFe' ? one(note, 'infNFe') : null;
  if (!inf) throw invalid('O arquivo não é o XML de uma NF-e.');

  const ide = one(inf, 'ide');
  if (field(ide, 'mod') !== '55') throw invalid('A nota não é uma NF-e modelo 55.');
  const accessKey = (inf.attributes['Id'] ?? '').replace(/^NFe/, '');
  const key = parseNfeAccessKey(accessKey);
  if (!key || accessKey.length !== 44) throw invalid('A chave de acesso da nota é inválida.');

  const protocol = at(root, 'protNFe/infProt');
  if (!protocol || !AUTHORIZED.has(field(protocol, 'cStat') ?? ''))
    throw new NfeReadError('not_authorized', 'O arquivo não traz a autorização da SEFAZ.');
  if (field(protocol, 'chNFe') !== accessKey) throw invalid('A autorização é de outra nota.');

  const emit = one(inf, 'emit');
  const issuerCnpj = normalizeCnpj(field(emit, 'CNPJ') ?? '');
  const recipientCnpj = normalizeCnpj(field(one(inf, 'dest'), 'CNPJ') ?? '');
  if (!isValidCnpj(issuerCnpj)) throw invalid('A nota não tem o CNPJ do emitente.');
  if (!isValidCnpj(recipientCnpj)) throw invalid('A nota não tem o CNPJ do destinatário.');
  const number = Number(matching(ide, 'nNF', /^\d{1,9}$/) ?? 0);
  if (number < 1) throw invalid('A nota não tem número.');
  const series = Number(matching(ide, 'serie', /^\d{1,3}$/) ?? -1);
  if (nfeKeyMismatch(accessKey, { issuerCnpj, series, number }))
    throw invalid('A chave de acesso não confere com o emitente, a série ou o número da nota.');
  const issuedOn = day(field(ide, 'dhEmi') ?? field(ide, 'dEmi'));
  if (!issuedOn) throw invalid('A nota não tem a data de emissão.');

  const total = one(inf, 'total');
  const icmsTotal = one(total, 'ICMSTot');
  const noteTotal = money(icmsTotal, 'vNF');
  const products = money(icmsTotal, 'vProd');
  if (!noteTotal || !products) throw invalid('A nota não tem o valor total.');

  const details = inf.children.filter((c) => c.name === 'det');
  if (details.length === 0 || details.length > MAX_ITEMS) throw invalid('A nota não tem itens.');
  const seen = new Set<number>();
  const authorized = new Date(field(protocol, 'dhRecbto') ?? '');
  return {
    accessKey,
    number,
    series,
    issuedOn,
    operation: words(ide, 'natOp', 120) ?? 'Não informada',
    issuer: {
      cnpj: issuerCnpj,
      name: words(emit, 'xNome', 200) ?? 'Não informado',
      state: matching(emit, 'enderEmit/UF', /^[A-Z]{2}$/),
      stateRegistration: matching(emit, 'IE', /^[0-9A-Z]{1,20}$/),
      taxRegime: matching(emit, 'CRT', /^[1-9]$/),
    },
    recipientCnpj,
    production: field(ide, 'tpAmb') === '1',
    authorizedAt: Number.isNaN(authorized.getTime()) ? null : authorized,
    total: noteTotal,
    totals: {
      products,
      discount: money(icmsTotal, 'vDesc'),
      freight: money(icmsTotal, 'vFrete'),
      insurance: money(icmsTotal, 'vSeg'),
      other: money(icmsTotal, 'vOutro'),
      icms: money(icmsTotal, 'vICMS'),
      icmsSt: money(icmsTotal, 'vST'),
      ipi: money(icmsTotal, 'vIPI'),
      pis: money(icmsTotal, 'vPIS'),
      cofins: money(icmsTotal, 'vCOFINS'),
      ibs: money(total, 'IBSCBSTot/gIBS/vIBS'),
      cbs: money(total, 'IBSCBSTot/gCBS/vCBS'),
    },
    installments: (one(inf, 'cobr')?.children.filter((c) => c.name === 'dup') ?? []).flatMap((dup) => {
      const amount = money(dup, 'vDup');
      return amount ? [{ number: words(dup, 'nDup', 30), dueOn: day(field(dup, 'dVenc')), amount }] : [];
    }),
    items: details.map((det) => itemOf(det, seen)),
  };
}
