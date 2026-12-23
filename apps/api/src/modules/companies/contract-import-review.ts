import { createHash } from 'node:crypto';
import {
  type ContractDocumentKind,
  type ContractDocumentStatus,
  type ContractImport,
  type ContractImportKind,
  contractPriceKey,
  importFieldInfo,
  type ImportField,
  IMPORT_FIELD_KEYS,
  type ImportFieldKey,
  type ImportPriceRow,
  type ImportPriceRowInput,
  type ImportRelatedContract,
  type ImportSource,
} from '@sl/contracts';
import type { FactKey, ContractReading } from '../../core/documents/contract-reading.js';
import type { PartyFieldKey } from '../../core/documents/contract-parties.js';
import type { PriceFound } from '../../core/documents/contract-price-rows.js';
import type { Excerpt } from '../../core/documents/contract-text.js';
import { checkField } from './contract-import-fields.js';
import { type CatalogItem, matchItem } from './contract-import-items.js';
import { type Identified, type Located, type OwnUnit, plain, unitsIn } from './contract-import-parties.js';
import { dosesOf, type PriceLine } from './contract-prices.js';
import { AMENDABLE_KEYS, amendmentDateProblem, type AppliedAmendment } from './contract-values.js';

/*
 * (ADR-0067) A revisão da importação: junta o que os documentos dizem, o que a pessoa corrigiu e o que já está no cadastro.
 * Conta pura, refeita a cada leitura: o que a pessoa corrigiu nunca se perde quando um documento é relido ou trocado.
 */

export interface ReviewDocument {
  readonly id: string;
  readonly kind: ContractDocumentKind;
  readonly status: ContractDocumentStatus;
  readonly reading: ContractReading;
}
/** O que a pessoa decidiu, à parte do que a leitura achou. */
export interface Corrections {
  readonly fields?: Partial<Record<ImportFieldKey, string | null>>;
  readonly prices?: Readonly<Record<string, ImportPriceRowInput>>;
  readonly kind?: ContractImportKind;
  readonly documentKinds?: Readonly<Record<string, ContractDocumentKind>>;
}
export interface RegisteredCompany {
  readonly id: string;
  readonly active: boolean;
  readonly values: Partial<Record<ImportFieldKey, string | null>>;
}
/** O contrato que o aditivo muda. */
export interface AmendedContract {
  readonly id: string;
  readonly number: number;
  readonly companyName: string;
  readonly companyCnpj: string;
  readonly values: Readonly<Record<string, string | null>>;
  /** A tabela que o aditivo altera. */
  readonly lines: readonly PriceLine[];
  readonly pendingAmendment: boolean;
  /** Para a data do aditivo não ficar antes do que já foi aprovado. */
  readonly amendments: readonly AppliedAmendment[];
  readonly tables: readonly { readonly status: string; readonly validFrom: string }[];
}
export interface CompanyContractRef extends Omit<ImportRelatedContract, 'reason'> {
  readonly current: boolean;
}
export interface ReviewInput {
  readonly kind: ContractImportKind;
  readonly documents: readonly ReviewDocument[];
  readonly corrections: Corrections;
  readonly parties: Identified;
  readonly units: readonly OwnUnit[];
  /** A unidade em que a pessoa está trabalhando. */
  readonly activeUnitId: string | null;
  /** Quem começou a importação: recebe os avisos enquanto ninguém escolhe outra pessoa. */
  readonly responsibleUserId: string | null;
  readonly catalog: readonly CatalogItem[];
  readonly company: RegisteredCompany | null;
  readonly companyContracts: readonly CompanyContractRef[];
  readonly contract: AmendedContract | null;
  readonly linkConfirmed: boolean;
}
export type Review = Pick<
  ContractImport,
  'related' | 'fields' | 'prices' | 'conflicts' | 'missingAnnexes' | 'summary' | 'plan' | 'blockers'
>;

const COMPANY_KEYS = IMPORT_FIELD_KEYS.filter((k) => importFieldInfo(k).group === 'company');
/** O representante é do contrato, embora apareça no grupo da empresa. */
export const COMPANY_COLUMNS: readonly ImportFieldKey[] = COMPANY_KEYS.filter(
  (k) => k !== 'representativeName' && k !== 'representativeRole',
);
const ADDRESS_KEYS: readonly ImportFieldKey[] = [
  'postalCode',
  'street',
  'number',
  'complement',
  'district',
  'city',
  'uf',
];
const LONG_KEYS = new Set<ImportFieldKey>(IMPORT_FIELD_KEYS.filter((k) => importFieldInfo(k).type === 'multiline'));
const CONTRACT_FORM_KEYS = IMPORT_FIELD_KEYS.filter((k) => k !== 'amendmentNumber' && k !== 'effectiveOn');
const AMENDMENT_FORM_KEYS = IMPORT_FIELD_KEYS.filter(
  (k) =>
    ['cnpj', 'amendmentNumber', 'signedOn', 'effectiveOn', 'tableValidFrom', 'tableValidTo'].includes(k) ||
    (AMENDABLE_KEYS as readonly string[]).includes(k),
);
/** Abaixo disto, o reconhecimento de imagem pode ter trocado letras. */
const LOW_CONFIDENCE = 60;

/** De qual campo da parte vem cada campo da empresa. */
const PARTY_FIELD: Partial<Record<ImportFieldKey, PartyFieldKey>> = {
  corporateName: 'corporateName',
  tradeName: 'tradeName',
  stateRegistration: 'stateRegistration',
  municipalRegistration: 'municipalRegistration',
  billingEmail: 'billingEmail',
  contactName: 'contactName',
  contactEmail: 'email',
  contactPhone: 'phone',
  postalCode: 'postalCode',
  street: 'street',
  number: 'number',
  complement: 'complement',
  district: 'district',
  city: 'city',
  uf: 'uf',
  representativeName: 'representativeName',
  representativeRole: 'representativeRole',
};

const sourceOf = (documentId: string, { page, quote, boxes }: Excerpt): ImportSource => ({
  documentId,
  page,
  quote,
  boxes: [...boxes],
});
const br = (iso: string): string => iso.split('-').reverse().join('/');
const sameValue = (key: ImportFieldKey, a: string | null, b: string | null): boolean =>
  a === b ||
  (a !== null && b !== null && importFieldInfo(key).type !== 'units' && plain(a) !== '' && plain(a) === plain(b));

interface Resolve {
  readonly registered?: string | null;
  /** O padrão do sistema: preenche, mas não é informação do contrato. */
  readonly fallback?: string | null;
  /** Sem valor, não confirma: o texto diz o que falta. */
  readonly required?: string;
  /** Sem valor, vale conferir, mas não impede. */
  readonly expected?: string;
  /** O padrão usado precisa do olhar de uma pessoa. */
  readonly doubt?: string;
  /** Empresa que já existe: o dado atual fica, e o do PDF aparece ao lado. */
  readonly keepRegistered?: boolean;
}

class ReviewBuilder {
  readonly fields = new Map<ImportFieldKey, ImportField>();
  readonly conflicts: Review['conflicts'] = [];
  private readonly input: ReviewInput;

  constructor(input: ReviewInput) {
    this.input = input;
  }

  value(key: ImportFieldKey): string | null {
    return this.fields.get(key)?.value ?? null;
  }
  corrected(key: ImportFieldKey): boolean {
    return this.input.corrections.fields?.[key] !== undefined;
  }

  /** Os valores que os documentos dão a um termo, um de cada. A tabela solta só fala da própria validade. */
  facts(key: FactKey): Located[] {
    const out: Located[] = [];
    const read = (kinds: readonly ContractDocumentKind[]): void => {
      for (const doc of this.input.documents) {
        if (!kinds.includes(doc.kind)) continue;
        for (const found of doc.reading.facts[key] ?? [])
          if (!out.some((f) => f.value === found.value)) out.push({ ...found, documentId: doc.id });
      }
    };
    read(['contract', 'amendment']);
    if (key === 'tableValidFrom' || key === 'tableValidTo') read(['price_table']);
    // O anexo comum só completa o que o contrato não disse.
    if (out.length === 0) read(['other']);
    return out;
  }

  resolve(key: ImportFieldKey, found: readonly Located[], options: Resolve = {}): void {
    const registered = options.registered ?? null;
    const base = {
      key,
      printed: null,
      registered,
      extracted: null,
      source: null,
      review: false,
      issue: null,
      blocking: false,
    };
    let facts = found.map((f) => ({ ...f, check: checkField(key, f.value) }));
    // "Prorroga de 31/12/2027 para 31/12/2028": o valor de hoje é a citação, e o outro é a mudança.
    if (registered !== null && this.input.kind === 'amendment' && facts.length > 1) {
      const others = facts.filter((f) => !sameValue(key, f.check.value, registered));
      if (others.length > 0) facts = others;
    }
    const first = facts[0];
    const extracted = facts.length === 1 && first ? first.check.value : null;
    const picked = first ? { extracted, source: sourceOf(first.documentId, first.source) } : {};
    const done = (field: Partial<ImportField> & Pick<ImportField, 'value' | 'origin'>): void => {
      this.fields.set(key, { ...base, ...picked, ...field });
    };

    const correction = this.input.corrections.fields?.[key];
    if (correction !== undefined) {
      const from = facts.find((f) => sameValue(key, f.check.value, correction));
      const origin =
        correction === null
          ? 'missing'
          : registered !== null && sameValue(key, correction, registered)
            ? 'registered'
            : from
              ? 'document'
              : 'edited';
      const missing = correction === null && options.required !== undefined;
      return done({
        value: correction,
        origin,
        ...(from ? { source: sourceOf(from.documentId, from.source), extracted: from.check.value } : {}),
        ...(missing ? { review: true, blocking: true, issue: options.required } : {}),
      });
    }
    if (facts.length > 1) {
      this.conflicts.push({
        key,
        message: `O documento traz valores diferentes para “${importFieldInfo(key).label}”.`,
        excerpts: facts.map((f) => ({ value: f.check.value ?? f.value, source: sourceOf(f.documentId, f.source) })),
      });
      return done({
        value: options.keepRegistered ? registered : null,
        origin: options.keepRegistered && registered !== null ? 'registered' : 'missing',
        review: true,
        blocking: !options.keepRegistered,
        issue: 'O documento traz valores diferentes. Escolha o que vale.',
      });
    }
    if (first) {
      if (!first.check.ok)
        return done({
          value: options.keepRegistered && registered !== null ? registered : first.check.value,
          origin: options.keepRegistered && registered !== null ? 'registered' : 'document',
          printed: first.printed ?? first.value,
          review: true,
          blocking: !(options.keepRegistered && registered !== null),
          issue: `${first.check.message}. O PDF traz “${first.printed ?? first.value}”.`,
        });
      if (registered !== null && sameValue(key, extracted, registered))
        return done({ value: registered, origin: 'registered' });
      if (registered !== null && options.keepRegistered)
        return done({
          value: registered,
          origin: 'registered',
          review: true,
          issue: 'O PDF traz um valor diferente do cadastro. Escolha qual fica.',
        });
      const faint = first.source.confidence < LOW_CONFIDENCE && !LONG_KEYS.has(key);
      return done({
        value: extracted,
        origin: 'document',
        printed: first.note ? (first.printed ?? null) : null,
        review: first.note !== undefined || faint,
        issue: first.note ?? (faint ? 'A imagem está pouco nítida neste trecho. Confira com o PDF.' : null),
      });
    }
    if (registered !== null) return done({ value: registered, origin: 'registered' });
    if (options.fallback !== undefined && options.fallback !== null)
      return done({
        value: options.fallback,
        origin: 'system',
        review: options.doubt !== undefined,
        issue: options.doubt ?? null,
      });
    const issue = options.required ?? options.expected ?? null;
    done({ value: null, origin: 'missing', review: issue !== null, blocking: options.required !== undefined, issue });
  }

  patch(key: ImportFieldKey, change: Partial<ImportField>): void {
    const field = this.fields.get(key);
    if (field) this.fields.set(key, { ...field, ...change });
  }
}

export function buildReview(input: ReviewInput): Review {
  const book = new ReviewBuilder(input);
  if (input.kind === 'contract') {
    companyFields(book, input);
    contractFields(book, input);
  } else amendmentFields(book, input);
  crossChecks(book, input);
  const prices = priceRows(book, input);
  if (input.contract) amendmentDates(book, input.contract, prices);
  const keys = input.kind === 'contract' ? CONTRACT_FORM_KEYS : AMENDMENT_FORM_KEYS;
  const fields = keys.flatMap((k) => book.fields.get(k) ?? []);
  const missingAnnexes = annexes(input, prices);
  const related = relatedContracts(book, input);
  return {
    related,
    fields,
    prices,
    conflicts: book.conflicts,
    missingAnnexes,
    summary: {
      filled: fields.filter((f) => f.value !== null && f.origin !== 'system').length,
      toReview: fields.filter((f) => f.review).length + prices.filter((p) => p.review && !p.removed).length,
      missingAnnexes: missingAnnexes.length,
    },
    plan: planOf(input, fields, prices),
    blockers: blockersOf(input, fields, prices),
  };
}

// ---------------------------------------------------------------- empresa

function companyFields(book: ReviewBuilder, input: ReviewInput): void {
  const { client, cnpj, issue } = input.parties;
  const { company, corrections } = input;
  const own = input.units.some((u) => cnpj !== null && u.cnpj === cnpj);
  const field: ImportField = {
    key: 'cnpj',
    value: cnpj,
    origin: cnpj === null ? 'missing' : company ? 'registered' : client?.cnpj === cnpj ? 'document' : 'edited',
    review: cnpj === null || issue !== null || own,
    issue: own
      ? 'Este CNPJ é da própria rede. Escolha a empresa conveniada.'
      : (issue ?? (cnpj === null ? 'Não achei o CNPJ da empresa. Informe o número.' : null)),
    blocking: cnpj === null || issue !== null || own,
    printed: null,
    registered: company ? cnpj : null,
    extracted: client?.cnpj ?? null,
    source: client?.cnpj && client.cnpj === cnpj ? sourceOf(client.documentId, client.source) : null,
  };
  book.fields.set('cnpj', field);

  const facts = (key: ImportFieldKey): readonly Located[] => {
    const from = PARTY_FIELD[key];
    return (from && client?.fields[from]) ?? [];
  };
  // Endereço de outro lugar não completa o do cadastro: misturaria dois endereços.
  const elsewhere =
    company !== null &&
    (['street', 'postalCode', 'city'] as const).some((key) => {
      const now = company.values[key] ?? null;
      const read = facts(key)[0]?.value;
      return now !== null && read !== undefined && !sameValue(key, checkField(key, read).value, now);
    });
  for (const key of COMPANY_COLUMNS) {
    if (key === 'cnpj') continue;
    const registered = company?.values[key] ?? null;
    book.resolve(key, facts(key), {
      registered,
      keepRegistered: company !== null,
      ...(key === 'corporateName' ? { required: 'Informe a razão social.' } : {}),
    });
    const now = book.fields.get(key)!;
    if (
      elsewhere &&
      ADDRESS_KEYS.includes(key) &&
      registered === null &&
      now.origin === 'document' &&
      corrections.fields?.[key] === undefined
    )
      book.patch(key, {
        value: null,
        origin: 'missing',
        review: true,
        issue: 'O PDF traz outro endereço. O cadastro continua como está, a menos que você troque.',
      });
  }
  for (const key of ['representativeName', 'representativeRole'] as const) book.resolve(key, facts(key));
}

// ---------------------------------------------------------------- contrato

/** Termos que vêm direto do texto, sem padrão nem obrigação. */
const PLAIN_KEYS = [
  'externalNumber',
  'object',
  'signedOn',
  'beneficiaries',
  'eligibility',
  'notes',
  'paymentMethod',
  'paymentTermEvent',
  'discountNotes',
  'adjustmentIndex',
  'adjustmentMonths',
  'nextAdjustmentOn',
  'renewal',
  'renewalNoticeDays',
  'terminationNoticeDays',
  'terminationNotes',
] as const satisfies readonly ImportFieldKey[];

function contractFields(book: ReviewBuilder, input: ReviewInput): void {
  for (const key of PLAIN_KEYS) book.resolve(key, book.facts(key));
  book.resolve('kind', book.facts('kind'), { fallback: 'corporate' });
  book.resolve('startsOn', book.facts('startsOn'), { required: 'Não achei o início da vigência. Informe a data.' });
  term(book, book.facts('endsOn'), book.facts('indefinite'), null, null);
  places(book, input);
  book.resolve('payer', book.facts('payer'), {
    required: 'O contrato não deixa claro quem paga: a empresa, pela fatura, ou a pessoa, no caixa. Escolha.',
  });
  const third = input.parties.parties.find((p) => p.role === 'payer');
  if (third && !book.corrected('payer') && !book.fields.get('payer')!.review)
    book.patch('payer', { review: true, issue: `O contrato cita ${third.name} como quem paga. Confira.` });
  book.resolve('paymentTermDays', book.facts('paymentTermDays'), { fallback: '30' });
  book.resolve('installments', book.facts('installments'), { fallback: '1' });
  book.resolve('lateFinePercent', book.facts('lateFinePercent'), { fallback: '0.00' });
  book.resolve('lateInterestPercent', book.facts('lateInterestPercent'), { fallback: '0.00' });
  book.resolve('renewalNeedsPriceTable', book.facts('renewalNeedsPriceTable'), { fallback: 'false' });
  book.resolve('responsibleUserId', [], { fallback: input.responsibleUserId });
  book.resolve('tableValidFrom', book.facts('tableValidFrom'), { fallback: book.value('startsOn') });
  book.resolve('tableValidTo', book.facts('tableValidTo'));
}

/** Fim e prazo indeterminado: um exclui o outro, e a falta do fim não vira prazo indeterminado sozinha. */
function term(
  book: ReviewBuilder,
  ends: readonly Located[],
  open: readonly Located[],
  registeredEnd: string | null,
  registeredOpen: string | null,
): void {
  const saysOpen = open.some((f) => f.value === 'true');
  book.resolve('endsOn', ends, { registered: registeredEnd });
  book.resolve('indefinite', open, { registered: registeredOpen, fallback: 'false' });
  if (book.corrected('indefinite') && book.value('indefinite') === 'true') {
    if (!book.corrected('endsOn'))
      book.patch('endsOn', { value: null, origin: 'missing', review: false, blocking: false, issue: null });
    return;
  }
  if (book.corrected('endsOn') && book.value('endsOn') !== null) {
    if (!book.corrected('indefinite'))
      book.patch('indefinite', { value: 'false', origin: 'system', review: false, issue: null });
    return;
  }
  if (saysOpen && ends.length > 0 && !book.corrected('endsOn')) {
    const issue = 'O documento traz uma data de fim e também fala em prazo indeterminado. Escolha o que vale.';
    book.conflicts.push({
      key: 'endsOn',
      message: issue,
      excerpts: [...ends, ...open].map((f) => ({
        value: f.value === 'true' ? 'Prazo indeterminado' : f.value,
        source: sourceOf(f.documentId, f.source),
      })),
    });
    book.patch('endsOn', { review: true, blocking: true, issue });
    return;
  }
  if (book.value('endsOn') === null && book.value('indefinite') !== 'true' && !book.fields.get('endsOn')!.blocking)
    book.patch('endsOn', {
      review: true,
      blocking: true,
      issue: 'Não achei a data do fim. Informe a data ou marque prazo indeterminado.',
    });
}

/** Quem atende e quem recebe, pelas frases do contrato e pelos CNPJs da clínica que ele cita. */
function places(book: ReviewBuilder, input: ReviewInput): void {
  const { units, parties, activeUnitId } = input;
  const active = units.filter((u) => u.active);
  const order = (ids: readonly string[]): string[] => active.filter((u) => ids.includes(u.id)).map((u) => u.id);
  const receiving = book
    .facts('receiving')
    .map((f) => ({ fact: f, ids: unitsIn(f.value, units, false) }))
    .filter((r) => r.ids.length === 1);
  const receivers = [...new Set(receiving.map((r) => r.ids[0]!))];
  book.resolve(
    'receivingUnitId',
    receivers.map((id) => ({ ...receiving.find((r) => r.ids[0] === id)!.fact, value: id })),
  );
  const unresolved = book.facts('receiving').find((f) => /centraliz/.test(plain(f.value)));
  if (receivers.length === 0 && unresolved && !book.corrected('receivingUnitId'))
    book.patch('receivingUnitId', {
      review: true,
      issue: 'O contrato centraliza o recebimento, mas não identifiquei a unidade. Escolha quem recebe.',
      source: sourceOf(unresolved.documentId, unresolved.source),
    });

  const said = book.facts('serving').flatMap((f) => {
    const ids = unitsIn(f.value, units, true);
    return ids.length > 0 ? [{ fact: f, ids }] : [];
  });
  let served = order(said.flatMap((s) => s.ids));
  let evidence: Located | undefined = said[0]?.fact;
  let doubt: string | undefined;
  if (served.length === 0) {
    const ours = parties.parties.filter((p) => p.ours && p.cnpj);
    served = order(active.filter((u) => ours.some((p) => p.cnpj === u.cnpj)).map((u) => u.id));
    if (served.length > 0) evidence = { value: '', source: ours[0]!.source, documentId: ours[0]!.documentId };
    if (served.length > 0 && served.length < active.length)
      doubt = 'O PDF só cita o CNPJ desta unidade. Confira se outra também atende.';
  }
  const fallback = activeUnitId && active.some((u) => u.id === activeUnitId) ? activeUnitId : (active[0]?.id ?? null);
  const receiver = book.value('receivingUnitId');
  const pick =
    served.length === 0
      ? fallback
      : receiver && served.includes(receiver)
        ? receiver
        : fallback && served.includes(fallback)
          ? fallback
          : served[0]!;
  book.resolve('unitId', [], { fallback: pick, required: 'Escolha a unidade responsável.' });
  const main = book.value('unitId');
  const all = served.length > 0 ? served : main ? [main] : [];
  const list = main ? [main, ...all.filter((id) => id !== main)].join(',') : null;
  if (evidence && served.length > 0 && list)
    book.resolve('unitIds', [{ ...evidence, value: list, ...(doubt ? { note: doubt } : {}) }]);
  else
    book.resolve('unitIds', [], {
      fallback: list,
      ...(active.length > 1 ? { doubt: 'O PDF não diz quais unidades atendem. Confira.' } : {}),
    });
  // A responsável sempre atende.
  const chosen = book.value('unitIds')?.split(',') ?? [];
  if (main && !chosen.includes(main)) book.patch('unitIds', { value: [main, ...chosen].join(',') });
}

// ---------------------------------------------------------------- aditivo

function amendmentFields(book: ReviewBuilder, input: ReviewInput): void {
  const { contract, parties, units } = input;
  const now = (key: ImportFieldKey): string | null => contract?.values[key] ?? null;
  const read = parties.client?.cnpj ?? null;
  const other = contract !== null && read !== null && read !== contract.companyCnpj;
  book.fields.set('cnpj', {
    key: 'cnpj',
    value: contract?.companyCnpj ?? read,
    origin: contract ? 'registered' : read ? 'document' : 'missing',
    review: other,
    issue: other ? 'O aditivo traz o CNPJ de outra empresa. Confira se o contrato é este mesmo.' : null,
    blocking: false,
    printed: null,
    registered: contract?.companyCnpj ?? null,
    extracted: read,
    source: parties.client ? sourceOf(parties.client.documentId, parties.client.source) : null,
  });
  book.resolve('amendmentNumber', book.facts('amendmentNumber'));
  book.resolve('signedOn', book.facts('signedOn'));
  const signed = book.value('signedOn');
  book.resolve('effectiveOn', book.facts('effectiveOn'), {
    fallback: signed,
    doubt: 'O aditivo não diz quando passa a valer. Usei a data da assinatura: confira.',
    required: 'Informe a partir de quando o aditivo vale.',
  });
  for (const key of AMENDABLE_KEYS) {
    if (key === 'endsOn' || key === 'indefinite' || key === 'unitIds' || key === 'receivingUnitId') continue;
    const from = PARTY_FIELD[key];
    const facts = from ? (parties.client?.fields[from] ?? []) : book.facts(key);
    book.resolve(key, facts, { registered: now(key) });
    // Uma cláusula repetida com outras palavras não é, por si só, uma mudança.
    const field = book.fields.get(key)!;
    if (LONG_KEYS.has(key) && field.origin === 'document' && field.registered !== null && !book.corrected(key))
      book.patch(key, { review: true, issue: 'O aditivo traz outro texto para esta condição. Confira se ela mudou.' });
  }
  const ends = book.facts('endsOn');
  term(book, ends, book.facts('indefinite'), now('endsOn'), now('indefinite'));
  // A prorrogação com data troca o prazo que era indeterminado, e o contrário também.
  if (
    ends.length > 0 &&
    now('indefinite') === 'true' &&
    !book.corrected('indefinite') &&
    book.facts('indefinite').length === 0
  )
    book.patch('indefinite', { value: 'false', origin: 'document' });
  if (book.value('indefinite') === 'true' && book.fields.get('endsOn')!.origin === 'registered')
    book.patch('endsOn', { value: null, origin: 'missing', review: false, blocking: false, issue: null });

  const receiving = book.facts('receiving').flatMap((f) => {
    const ids = unitsIn(f.value, units, false);
    return ids.length === 1 ? [{ ...f, value: ids[0]! }] : [];
  });
  book.resolve('receivingUnitId', receiving.slice(0, 1), { registered: now('receivingUnitId') });
  const current = now('unitIds');
  const served = book.facts('serving').flatMap((f) => unitsIn(f.value, units, true).map((id) => ({ id, fact: f })));
  const added = served.filter((s) => !current?.split(',').includes(s.id));
  // O aditivo parcial acrescenta a unidade que cita; tirar uma unidade é decisão da pessoa.
  if (current && added.length > 0)
    book.resolve('unitIds', [{ ...added[0]!.fact, value: [current, ...new Set(added.map((a) => a.id))].join(',') }], {
      registered: current,
    });
  else book.resolve('unitIds', [], { registered: current });

  book.resolve('tableValidFrom', book.facts('tableValidFrom'), { fallback: book.value('effectiveOn') });
  book.resolve('tableValidTo', book.facts('tableValidTo'));
}

// ---------------------------------------------------------------- regras entre campos

function crossChecks(book: ReviewBuilder, input: ReviewInput): void {
  const units = new Map(input.units.map((u) => [u.id, u]));
  const starts = input.kind === 'amendment' ? (input.contract?.values.startsOn ?? null) : book.value('startsOn');
  const block = (key: ImportFieldKey, issue: string): void => book.patch(key, { review: true, blocking: true, issue });
  const ends = book.value('endsOn');
  if (starts && ends && ends < starts) block('endsOn', `O fim é anterior ao início (${br(starts)}).`);
  if (ends && book.value('indefinite') === 'true' && book.corrected('endsOn') && book.corrected('indefinite'))
    block('endsOn', 'O contrato por prazo indeterminado não tem data de fim.');
  const [from, to] = [book.value('tableValidFrom'), book.value('tableValidTo')];
  if (from && to && to < from) block('tableValidTo', 'A tabela termina antes de começar.');
  for (const key of ['unitId', 'unitIds', 'receivingUnitId'] as const) {
    const ids = book.value(key)?.split(',') ?? [];
    if (ids.some((id) => !units.get(id)?.active)) block(key, 'Escolha uma unidade ativa da rede.');
  }
}

/** Os aditivos valem na ordem: o novo não começa antes do início, nem do último aditivo, nem da última tabela. */
function amendmentDates(book: ReviewBuilder, contract: AmendedContract, prices: readonly ImportPriceRow[]): void {
  const effectiveOn = book.value('effectiveOn');
  if (!effectiveOn || !contract.values.startsOn) return;
  const changesPrices = prices.some((p) => p.change !== 'same');
  const problem = amendmentDateProblem(
    { effectiveOn, tableFrom: changesPrices ? (book.value('tableValidFrom') ?? effectiveOn) : null },
    contract.values.startsOn,
    contract.amendments,
    contract.tables,
  );
  if (problem) book.patch(problem.key, { review: true, blocking: true, issue: problem.message });
}

// ---------------------------------------------------------------- preços

const LOST_ROW = 'Você corrigiu esta linha, e a nova leitura não a encontrou. Confira se ela continua valendo.';

const cents = (value: string): number => Math.round(Number(value) * 100);
const signed = (value: number): string => `${value < 0 ? '-' : ''}${(Math.abs(value) / 100).toFixed(2)}`;

/**
 * O nome de cada linha lida: o documento e o que ela diz, sem o preço. Reler o arquivo muda a ordem das linhas (uma página
 * que faltava, por exemplo), e a correção da pessoa tem de continuar na linha certa.
 */
export function priceRowIds(documentId: string, rows: readonly PriceFound[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const said = [plain(row.description), row.itemKind, row.quantity, plain(row.unitText ?? ''), row.removed];
    const hash = createHash('sha256').update(JSON.stringify(said)).digest('hex').slice(0, 16);
    const nth = seen.get(hash) ?? 0;
    seen.set(hash, nth + 1);
    return `${documentId}:${hash}${nth > 0 ? `-${String(nth)}` : ''}`;
  });
}
/** A correção que veio do arquivo trocado: vale para a mesma linha do arquivo novo, se ela existir. */
export const inheritedId = (id: string): string => id.replace(':', ':~');

/** Trocar o arquivo leva as correções dos preços para o novo. */
export const inheritPrices = (
  prices: Corrections['prices'],
  from: string,
  to: string,
): NonNullable<Corrections['prices']> =>
  Object.fromEntries(
    Object.entries(prices ?? {}).map(([id, fix]) => {
      if (!id.startsWith(`${from}:`)) return [id, fix];
      const moved = inheritedId(`${to}:${id.slice(from.length + 1).replace('~', '')}`);
      return [moved, { ...fix, id: moved }];
    }),
  );

function priceRows(book: ReviewBuilder, input: ReviewInput): ImportPriceRow[] {
  const served = book.value('unitIds')?.split(',').filter(Boolean) ?? [];
  const fixes = input.corrections.prices ?? {};
  const item = new Map(input.catalog.map((i) => [`${i.itemKind}:${i.itemId}`, i]));
  const current = new Map((input.contract?.lines ?? []).map((l) => [contractPriceKey(l), l]));
  const used = new Set<string>();
  const rows: ImportPriceRow[] = [];

  const add = (id: string, read: { row: PriceFound; documentId: string } | null, lost = false): void => {
    const fix = fixes[id] ?? fixes[inheritedId(id)];
    const row = read?.row ?? null;
    const match = row
      ? matchItem(row, input.catalog)
      : { item: null, candidates: [] as ImportPriceRow['candidates'], issue: 'Escolha o item.' };
    const unitText = row?.unitText ?? null;
    const readUnits = unitText ? unitsIn(unitText, input.units, true) : [];
    const kind = fix ? fix.itemKind : (match.item?.itemKind ?? row?.itemKind ?? null);
    const itemId = fix ? fix.itemId : (match.item?.itemId ?? null);
    const chosen = kind && itemId ? item.get(`${kind}:${itemId}`) : undefined;
    const unitId = fix ? fix.unitId : readUnits.length === 1 ? readUnits[0]! : null;
    const doses = chosen?.itemKind === 'package' ? dosesOf(chosen.composition) : 1;
    const said = fix ? fix.quantity : (row?.quantity ?? 1);
    const quantity = chosen?.itemKind === 'package' && said === 1 ? Math.max(doses, 1) : said;
    const price = fix ? fix.price : (row?.price ?? null);
    const key = kind && itemId ? contractPriceKey({ itemKind: kind, itemId, unitId }) : null;
    const now = key ? current.get(key) : undefined;
    const excluded = row?.removed === true && !fix;
    const left = fix?.removed === true || excluded;
    if (left && !excluded && now === undefined && row === null) return;
    // Deixar de fora a proposta não tira o item do contrato: a linha atual volta a aparecer sozinha.
    if (now && key && (!left || excluded)) used.add(key);

    const issues: string[] = [];
    if (!left) {
      if (!chosen)
        issues.push(
          fix?.itemId
            ? 'Este item não está mais ativo no cadastro. Escolha outro.'
            : (match.issue ?? 'Escolha o item.'),
        );
      else if (!fix && match.issue) issues.push(match.issue);
      if (chosen?.itemKind === 'package' && quantity !== doses)
        issues.push(`O pacote do cadastro tem ${String(doses)} dose(s), e a tabela fala em ${String(quantity)}.`);
      if (chosen && chosen.itemKind !== 'package' && quantity !== 1)
        issues.push(
          `Este preço é de ${String(quantity)} doses juntas. Escolha um pacote ou informe o preço de uma dose.`,
        );
      if (price === null) issues.push((!fix && row?.issue) || 'Informe o preço.');
      if (unitText && readUnits.length === 0 && !fix && !/tod[ao]s|ambas/.test(plain(unitText)))
        issues.push(`Não identifiquei a unidade “${unitText}”. Escolha.`);
      if (unitId && !served.includes(unitId)) issues.push('O contrato não atende esta unidade.');
    }
    const note = left ? null : !fix ? (row?.issue ?? null) : lost ? LOST_ROW : null;
    const edited = fix !== undefined && !(row && fix.price === row.price && fix.removed === false);
    rows.push({
      id,
      itemKind: kind,
      itemId: chosen ? itemId : null,
      itemName: chosen?.name ?? null,
      candidates: fix ? [] : [...match.candidates],
      description: fix ? fix.description : (row?.description ?? null),
      unitId,
      quantity,
      price,
      listPrice: fix ? fix.listPrice : (row?.listPrice ?? null),
      discountPercent: fix ? fix.discountPercent : (row?.discountPercent ?? null),
      paymentMethod: fix ? fix.paymentMethod : (row?.paymentMethod ?? null),
      currentPrice: now?.price ?? null,
      difference: now && price !== null && !left ? signed(cents(price) - cents(now.price)) : null,
      change:
        excluded && now
          ? 'removed'
          : !now
            ? 'added'
            : now.price === price && now.quantity === quantity
              ? 'same'
              : 'changed',
      origin: edited ? 'edited' : row ? 'document' : 'missing',
      review: issues.length > 0 || note !== null,
      issue: issues[0] ?? note,
      blocking: issues.length > 0,
      removed: left,
      source: read && row ? sourceOf(read.documentId, row.source) : null,
    });
  };

  for (const doc of input.documents) {
    const ids = priceRowIds(doc.id, doc.reading.prices);
    doc.reading.prices.forEach((row, i) => add(ids[i]!, { row, documentId: doc.id }));
    // A pessoa corrigiu uma linha que a nova leitura não trouxe: ela continua, com o aviso.
    for (const id of Object.keys(fixes))
      if (id.startsWith(`${doc.id}:`) && !id.includes(':~') && !ids.includes(id)) add(id, null, true);
  }
  for (const id of Object.keys(fixes)) if (id.startsWith('new:')) add(id, null);
  markRepeated(rows);

  // O aditivo parcial: o que ele não cita continua na tabela, com o preço de hoje.
  for (const [key, line] of current) {
    if (used.has(key)) continue;
    const id = `current:${key}`;
    const fix = fixes[id];
    const known = item.get(`${line.itemKind}:${line.itemId}`);
    const removed = fix?.removed === true;
    const price = fix?.price ?? line.price;
    const outside = line.unitId !== null && !served.includes(line.unitId);
    const issue = removed
      ? null
      : !known
        ? 'Este item não está mais ativo no cadastro. Tire da tabela ou reative o item.'
        : outside
          ? 'O contrato deixou de atender esta unidade. Tire a linha da tabela.'
          : null;
    rows.push({
      id,
      itemKind: line.itemKind,
      itemId: line.itemId,
      itemName: known?.name ?? line.description,
      candidates: [],
      description: line.description,
      unitId: line.unitId,
      quantity: line.quantity,
      price,
      listPrice: fix ? fix.listPrice : line.listPrice,
      discountPercent: fix ? fix.discountPercent : line.discountPercent,
      paymentMethod: fix ? fix.paymentMethod : line.paymentMethod,
      currentPrice: line.price,
      difference: removed ? null : signed(cents(price) - cents(line.price)),
      change: removed ? 'removed' : price === line.price ? 'same' : 'changed',
      origin: price === line.price ? 'registered' : 'edited',
      review: issue !== null,
      issue,
      blocking: issue !== null,
      removed,
      source: null,
    });
  }
  return rows;
}

/** O mesmo item duas vezes: com o mesmo preço, fica uma linha; com preços diferentes, a pessoa escolhe. */
function markRepeated(rows: ImportPriceRow[]): void {
  const first = new Map<string, ImportPriceRow>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.removed || !row.itemKind || !row.itemId) continue;
    const key = contractPriceKey({ itemKind: row.itemKind, itemId: row.itemId, unitId: row.unitId });
    const known = first.get(key);
    if (!known) {
      first.set(key, row);
      continue;
    }
    if (known.price === row.price && known.quantity === row.quantity) {
      rows.splice(i--, 1);
      continue;
    }
    const issue = 'Há dois preços para o mesmo item. Deixe só um.';
    Object.assign(known, { review: true, blocking: true, issue });
    Object.assign(row, { review: true, blocking: true, issue });
  }
}

// ---------------------------------------------------------------- anexos, contratos parecidos e resumo

function annexes(input: ReviewInput, prices: readonly ImportPriceRow[]): Review['missingAnnexes'] {
  const { documents } = input;
  const present = new Set(documents.flatMap((d) => d.reading.annexes.present));
  const read = documents.filter((d) => d.status === 'read');
  const table = read.some((d) => d.kind === 'price_table') && prices.some((p) => p.source !== null);
  const seen = new Set<string>();
  return read.flatMap((doc) =>
    doc.reading.annexes.cited.flatMap((a) => {
      if (present.has(a.label) || seen.has(a.label) || (a.prices && table)) return [];
      seen.add(a.label);
      return [{ label: a.label, prices: a.prices, source: sourceOf(doc.id, a.source) }];
    }),
  );
}

export const sameNumber = (a: string | null, b: string | null): boolean => {
  const norm = (v: string | null): string =>
    (v ?? '')
      .replace(/[^0-9A-Za-z]/g, '')
      .replace(/^0+/, '')
      .toUpperCase();
  return norm(a) !== '' && norm(a) === norm(b);
};

function relatedContracts(book: ReviewBuilder, input: ReviewInput): ImportRelatedContract[] {
  const number =
    input.kind === 'amendment' ? (book.facts('contractRef')[0]?.value ?? null) : book.value('externalNumber');
  const [starts, ends] = [book.value('startsOn'), book.value('endsOn')];
  return input.companyContracts.flatMap(({ current, ...c }): ImportRelatedContract[] => {
    if (sameNumber(c.externalNumber, number)) return [{ ...c, reason: 'same_number' }];
    const overlaps =
      starts !== null && (c.endsOn === null || c.endsOn >= starts) && (ends === null || c.startsOn <= ends);
    return (input.kind === 'amendment' ? current : overlaps) ? [{ ...c, reason: 'same_period' }] : [];
  });
}

function planOf(input: ReviewInput, fields: readonly ImportField[], prices: readonly ImportPriceRow[]): Review['plan'] {
  const companyChanges =
    input.kind === 'contract' && input.company
      ? fields
          .filter(
            (f) =>
              COMPANY_COLUMNS.includes(f.key) && f.key !== 'cnpj' && f.value !== (input.company!.values[f.key] ?? null),
          )
          .map((f) => ({ key: f.key, before: input.company!.values[f.key] ?? null, after: f.value }))
      : [];
  const termChanges =
    input.kind === 'amendment' && input.contract
      ? fields
          .filter(
            (f) =>
              (AMENDABLE_KEYS as readonly string[]).includes(f.key) &&
              f.value !== (input.contract!.values[f.key] ?? null),
          )
          .map((f) => ({ key: f.key, before: input.contract!.values[f.key] ?? null, after: f.value }))
      : [];
  const count = (change: ImportPriceRow['change']): number =>
    prices.filter((p) => p.change === change && (change === 'removed' || !p.removed)).length;
  return {
    company:
      input.kind === 'amendment' ? 'none' : !input.company ? 'create' : companyChanges.length > 0 ? 'update' : 'link',
    companyChanges,
    contract: input.kind === 'amendment' ? 'amend' : 'create',
    termChanges,
    prices: { added: count('added'), changed: count('changed'), removed: count('removed'), same: count('same') },
  };
}

function blockersOf(
  input: ReviewInput,
  fields: readonly ImportField[],
  prices: readonly ImportPriceRow[],
): Review['blockers'] {
  const out: Review['blockers'] = [];
  if (input.documents.some((d) => d.status === 'queued' || d.status === 'reading'))
    out.push({ target: 'reading', message: 'A leitura dos documentos ainda não terminou.' });
  if (input.kind === 'contract' && input.company && !input.company.active)
    out.push({
      target: 'field:cnpj',
      message: 'Esta empresa está desativada no cadastro. Reative antes de confirmar.',
    });
  if (input.kind === 'amendment') {
    if (!input.contract) out.push({ target: 'link', message: 'Escolha o contrato que este aditivo muda.' });
    else if (!input.linkConfirmed)
      out.push({
        target: 'link',
        message: `Confirme que o aditivo é do contrato nº ${String(input.contract.number)}.`,
      });
    if (input.contract?.pendingAmendment)
      out.push({
        target: 'link',
        message: 'Este contrato já tem um aditivo esperando aprovação. Decida aquele antes.',
      });
  }
  for (const f of fields)
    if (f.blocking)
      out.push({ target: `field:${f.key}`, message: `${importFieldInfo(f.key).label}: ${f.issue ?? 'confira'}` });
  for (const p of prices)
    if (p.blocking && !p.removed)
      out.push({
        target: `price:${p.id}`,
        message: `${p.itemName ?? p.description ?? 'Item'}: ${p.issue ?? 'confira'}`,
      });
  if (input.kind === 'amendment' && input.contract && out.length === 0) {
    if (prices.length > 0 && prices.every((p) => p.removed))
      out.push({
        target: 'prices',
        message: 'O contrato precisa de ao menos um preço. Se ele acabou, encerre o contrato.',
      });
    const terms = fields.some(
      (f) =>
        (AMENDABLE_KEYS as readonly string[]).includes(f.key) && f.value !== (input.contract!.values[f.key] ?? null),
    );
    if (!terms && !prices.some((p) => (p.change !== 'same' && !p.removed) || p.change === 'removed'))
      out.push({
        target: 'changes',
        message: 'O aditivo ainda não muda nada no contrato. Confira os campos e os preços.',
      });
  }
  return out;
}
