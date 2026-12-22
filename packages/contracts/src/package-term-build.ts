import { formatCnpj, formatPhone, maskEmail } from './br.js';
import { centsToMoney, moneyToCents, splitInstallments } from './money.js';
import {
  PACKAGE_TERM_PENDENCIES,
  type PackageTermContent,
  type PackageTermPendency,
  type PackageTermPendencyCode,
  type PackageTermSigner,
  type PackageTermSignerRole,
  type PackageTermTarget,
} from './package-contract.js';
import { normalizePackageParties, type PackagePartiesInput } from './package-parties.js';
import { fillTermFields, type PackageTermField } from './package-term-fields.js';
import { isPackageTermModel } from './package-term-model.js';
import type { GuardianRelationship } from './patients.js';
import { PAYMENT_METHOD_LABELS, type PaymentMethod } from './sales.js';

/*
 * ADR-0065 (0.87.0): a montagem do termo do pacote, sem banco nem rede. A API e a API fictícia dos testes usam estas
 * mesmas funções; a tela só mostra o resultado que vem do servidor.
 */

/** Destino do convite: o WhatsApp da própria pessoa ou, sem ele, o e-mail dela. Nunca o contato de outra. */
export interface SignerContact {
  readonly channel: 'whatsapp' | 'email';
  readonly value: string;
  readonly hint: string;
}
export interface PartyPerson {
  /** O cadastro que vale hoje (o unificado, quando o escolhido virou duplicado). */
  readonly id: string;
  /** Nome do documento: o social com o civil ao lado, para bater com o CPF. */
  readonly documentName: string;
  readonly displayName: string;
  readonly birthDate: string | null;
  readonly isMinor: boolean;
  readonly active: boolean;
  readonly document: { readonly open: string; readonly masked: string } | null;
  readonly contact: SignerContact | null;
}

/** Tudo o que o termo usa, já lido do banco. Sem CNS, observações nem dado clínico. */
export interface TermFacts {
  readonly saleNumber: number | null;
  readonly saleStatus: string;
  /** Dia da confirmação no fuso da unidade. */
  readonly saleDate: string | null;
  readonly unit: {
    readonly name: string;
    readonly corporateName: string;
    readonly cnpj: string;
    readonly address: string | null;
    readonly phone: string | null;
    readonly email: string | null;
  };
  readonly clinic: {
    readonly userId: string;
    readonly name: string;
    readonly role: string;
    readonly email: string;
  } | null;
  readonly parties: PackagePartiesInput;
  readonly people: ReadonlyMap<string, PartyPerson>;
  readonly beneficiaryPersonId: string;
  readonly payerPersonId: string | null;
  /** Vínculos legais que valem hoje para o beneficiário. */
  readonly legalLinks: ReadonlyMap<string, GuardianRelationship>;
  readonly packageName: string;
  readonly units: readonly string[];
  readonly usageMonths: number | null;
  readonly endsOn: string | null;
  /** As doses e o total contratados na venda. O cancelamento posterior não os muda: ele aparece como pendência. */
  readonly lines: readonly { vaccineName: string; doses: number; unitCents: bigint }[];
  readonly total: string;
  readonly cancelledDoses: 'none' | 'some' | 'all';
  readonly saleTotal: string;
  readonly otherItems: boolean;
  readonly openCents: bigint;
  readonly payments: readonly { method: PaymentMethod; amount: string; installments: number; paidOn: string }[];
  readonly term: { readonly version: number; readonly body: string };
}

/**
 * As escolhas pelo cadastro que vale hoje. Dois cadastros da mesma pessoa, unificados depois da escolha, viram uma
 * identificação só: quem contrata não reaparece como responsável financeiro.
 */
export const currentParties = (
  parties: PackagePartiesInput,
  people: ReadonlyMap<string, PartyPerson>,
): PackagePartiesInput => {
  const of = (id: string | null) => (id ? (people.get(id)?.id ?? id) : null);
  return normalizePackageParties({
    contractorPersonId: of(parties.contractorPersonId),
    legalRepresentativePersonId: of(parties.legalRepresentativePersonId),
    debtAssumedByPersonId: of(parties.debtAssumedByPersonId),
  });
};

const brDate = (iso: string | null): string => (iso ? iso.split('-').reverse().join('/') : '');
const brMoney = (value: string): string =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value));

/** O conteúdo do termo. `open` traz o CPF completo (papel e documento enviado); sem ele, a máscara (tela). */
export function termContent(f: TermFacts, open: boolean): PackageTermContent {
  const get = (id: string | null) => (id ? f.people.get(id) : undefined);
  const party = (p: PartyPerson | undefined) =>
    p
      ? {
          personId: p.id,
          name: p.documentName,
          document: p.document ? (open ? p.document.open : p.document.masked) : null,
        }
      : null;
  const contractor = party(get(f.parties.contractorPersonId));
  const guardian = party(get(f.parties.debtAssumedByPersonId));
  const beneficiary = get(f.beneficiaryPersonId);
  const representative = get(f.parties.legalRepresentativePersonId);
  const payer = get(f.payerPersonId);
  const confirmed = f.saleNumber !== null;
  const contact = [f.unit.phone ? formatPhone(f.unit.phone) : null, f.unit.email].filter(Boolean).join(' · ') || null;
  const content: Omit<PackageTermContent, 'body'> = {
    saleNumber: f.saleNumber,
    saleDate: f.saleDate,
    unit: {
      name: f.unit.name,
      corporateName: f.unit.corporateName,
      cnpj: f.unit.cnpj,
      address: f.unit.address,
      contact,
    },
    contractor,
    payerIfDifferent: payer && payer.id !== contractor?.personId ? payer.documentName : null,
    // Um devedor só, sempre: outra pessoa entra apenas quando assumiu a dívida por escolha (cláusula 9).
    debtor: guardian ? 'financial_guardian' : 'contractor',
    financialGuardian: guardian,
    beneficiary: {
      personId: beneficiary?.id ?? f.beneficiaryPersonId,
      name: beneficiary?.documentName ?? '',
      birthDate: beneficiary?.birthDate ?? null,
    },
    legalRepresentative: representative
      ? {
          personId: representative.id,
          name: representative.documentName,
          relationship: f.legalLinks.get(representative.id) ?? null,
        }
      : null,
    packageName: f.packageName,
    units: [...f.units],
    startsOn: confirmed ? f.saleDate : null,
    endsOn: f.endsOn,
    lines: f.lines.map((l) => ({
      vaccineName: l.vaccineName,
      doses: l.doses,
      unitPrice: centsToMoney(l.unitCents),
      subtotal: centsToMoney(l.unitCents * BigInt(l.doses)),
    })),
    total: f.total,
    payments: f.payments.map((p) => {
      const [first = 0n, other = first] = splitInstallments(moneyToCents(p.amount), p.installments);
      return {
        ...p,
        installmentAmount: centsToMoney(other),
        firstInstallmentAmount: first === other ? null : centsToMoney(first),
      };
    }),
    paymentSharedWithSale: f.otherItems ? f.saleTotal : null,
    clinicRepresentative: f.clinic ? { name: f.clinic.name, role: f.clinic.role } : null,
    termVersion: f.term.version,
    officialModel: isPackageTermModel(f.term.body),
  };
  const values: Record<PackageTermField, string> = {
    venda_numero: f.saleNumber === null ? '' : String(f.saleNumber),
    data_venda: brDate(f.saleDate),
    razao_social: f.unit.corporateName,
    unidade: f.unit.name,
    cnpj_unidade: formatCnpj(f.unit.cnpj),
    endereco_unidade: f.unit.address ?? '',
    contato_unidade: contact ?? '',
    nome_contratante: contractor?.name ?? '',
    cpf_contratante: contractor?.document ?? '',
    pagador_se_diferente: content.payerIfDifferent ?? '',
    marca_contratante: guardian ? ' ' : 'X',
    marca_responsavel: guardian ? 'X' : ' ',
    responsavel_financeiro: guardian?.name ?? '',
    cpf_responsavel_financeiro: guardian?.document ?? '',
    nome_beneficiario: content.beneficiary.name,
    nascimento_beneficiario: brDate(content.beneficiary.birthDate),
    representante_legal: content.legalRepresentative?.name ?? '',
    pacote: f.packageName,
    unidades_uso: f.units.join(', '),
    prazo_inicio: brDate(content.startsOn),
    prazo_final: brDate(content.endsOn),
    total: brMoney(f.total),
    pagamento: [...new Set(f.payments.map((p) => PAYMENT_METHOD_LABELS[p.method]))].join(', '),
    representante_clinica: f.clinic?.name ?? '',
    funcao_representante_clinica: f.clinic?.role ?? '',
  };
  return { ...content, body: fillTermFields(f.term.body, values) };
}

export interface TermSigner {
  readonly role: PackageTermSignerRole;
  readonly name: string;
  readonly personId: string | null;
  readonly userId: string | null;
  readonly contact: SignerContact | null;
}

/**
 * Quem assina: o contratante, o representante da clínica e, só quando assumiu a dívida, o responsável financeiro. Ser
 * representante legal, contato ou pagador não gera convite.
 */
export function termSigners(f: TermFacts): TermSigner[] {
  const out: TermSigner[] = [];
  const person = (role: 'contractor' | 'financial_guardian', id: string | null) => {
    const p = id ? f.people.get(id) : undefined;
    if (p) out.push({ role, name: p.documentName, personId: p.id, userId: null, contact: p.contact });
  };
  person('contractor', f.parties.contractorPersonId);
  if (f.clinic) {
    out.push({
      role: 'clinic',
      name: f.clinic.name,
      personId: null,
      userId: f.clinic.userId,
      contact: { channel: 'email', value: f.clinic.email, hint: maskEmail(f.clinic.email) },
    });
  }
  person('financial_guardian', f.parties.debtAssumedByPersonId);
  return out;
}

export const signerView = (s: TermSigner): PackageTermSigner => ({
  role: s.role,
  name: s.name,
  channel: s.contact?.channel ?? null,
  destination: s.contact?.hint ?? null,
  signedAt: null,
});

/** O que falta, com o lugar exato que resolve. A ficha e a venda nunca são impedidas por isto. */
export function termPendencies(f: TermFacts): PackageTermPendency[] {
  const out: PackageTermPendency[] = [];
  const add = (
    code: PackageTermPendencyCode,
    blocks: 'print' | 'send',
    target: PackageTermTarget | null,
    personId: string | null = null,
  ) => out.push({ code, label: PACKAGE_TERM_PENDENCIES[code], target, personId, blocks });
  const get = (id: string | null) => (id ? f.people.get(id) : undefined);

  if (f.saleStatus === 'cancelled') add('sale_cancelled', 'print', null);
  else if (f.saleNumber === null) add('sale_not_confirmed', 'print', null);
  else if (f.cancelledDoses === 'all') add('package_cancelled', 'print', null);
  else if (f.cancelledDoses === 'some') add('package_doses_cancelled', 'send', null);

  const contractor = get(f.parties.contractorPersonId);
  if (!contractor) add('contractor_missing', 'print', 'parties');
  else {
    if (!contractor.active) add('contractor_inactive', 'print', 'parties', contractor.id);
    if (contractor.isMinor) add('contractor_minor', 'print', 'parties', contractor.id);
    if (!contractor.document) add('contractor_document_missing', 'print', 'person', contractor.id);
    if (!contractor.contact) add('contractor_contact_missing', 'send', 'person', contractor.id);
  }
  const beneficiary = get(f.beneficiaryPersonId);
  // Quem tem representante legal não contrata sozinho (o menor já aparece acima).
  if (contractor && contractor.id === beneficiary?.id && !contractor.isMinor && f.legalLinks.size > 0) {
    add('contractor_represented', 'print', 'parties', contractor.id);
  }
  if (!beneficiary?.birthDate) {
    add('beneficiary_birth_date_missing', 'print', 'person', beneficiary?.id ?? f.beneficiaryPersonId);
  }
  const representative = get(f.parties.legalRepresentativePersonId);
  if (f.parties.legalRepresentativePersonId) {
    if (!representative || !f.legalLinks.has(representative.id)) {
      add('legal_representative_invalid', 'print', 'parties', beneficiary?.id ?? null);
    }
  } else if (beneficiary?.isMinor || f.legalLinks.size > 0) {
    add('legal_representative_missing', 'print', 'parties', beneficiary?.id ?? null);
  }
  const guardian = get(f.parties.debtAssumedByPersonId);
  if (guardian) {
    if (!guardian.active) add('financial_guardian_inactive', 'print', 'parties', guardian.id);
    if (guardian.isMinor) add('financial_guardian_minor', 'print', 'parties', guardian.id);
    if (!guardian.document) add('financial_guardian_document_missing', 'print', 'person', guardian.id);
    if (!guardian.contact) add('financial_guardian_contact_missing', 'send', 'person', guardian.id);
  }
  const destinations = termSigners(f).flatMap((s) => (s.contact ? [s.contact.value.toLowerCase()] : []));
  if (new Set(destinations).size < destinations.length) {
    add('signers_same_contact', 'send', 'person', guardian?.id ?? contractor?.id ?? null);
  }
  if (!f.clinic) add('clinic_representative_missing', 'send', 'settings');
  if (!f.unit.phone && !f.unit.email) add('unit_contact_missing', 'print', 'settings');
  if (!f.unit.address) add('unit_address_missing', 'print', 'unit');
  // O modelo oficial exige a data final (cláusula 2). Outro texto publicado pode não exigir.
  const hasEnd = f.saleNumber === null ? f.usageMonths !== null : f.endsOn !== null;
  if (!hasEnd && isPackageTermModel(f.term.body)) add('package_end_missing', 'print', 'package');
  if (f.saleNumber !== null && f.saleStatus !== 'cancelled' && f.openCents > 0n) {
    add('payment_missing', 'print', 'payment');
  }
  return out;
}

/** O que ainda importa mostrar com o documento já enviado ou assinado: o que foi cancelado depois dele. */
export const cancellationPendencies = (f: TermFacts): PackageTermPendency[] =>
  termPendencies(f).filter((p) => CANCELLATIONS.includes(p.code));
const CANCELLATIONS: readonly PackageTermPendencyCode[] = [
  'sale_cancelled',
  'package_cancelled',
  'package_doses_cancelled',
];

/** O que a conferência acompanha: mudou depois dela (ou do envio), a tela destaca. */
export const REVIEW_LABELS: Readonly<Record<string, string>> = {
  'contractor.name': 'Nome do contratante',
  'contractor.document': 'CPF do contratante',
  'contractor.contact': 'Contato do contratante',
  'beneficiary.name': 'Nome do beneficiário',
  'beneficiary.birthDate': 'Nascimento do beneficiário',
  'legalRepresentative.name': 'Nome do representante legal',
  'debtAssumedBy.name': 'Nome do responsável financeiro',
  'debtAssumedBy.document': 'CPF do responsável financeiro',
  'debtAssumedBy.contact': 'Contato do responsável financeiro',
};
export type ReviewDigest = Readonly<Record<string, string>>;

/** Campos presentes nas duas conferências e com valores diferentes (dado que passou a existir também conta). */
export const reviewChanges = (before: unknown, now: ReviewDigest): string[] => {
  const old = (before ?? {}) as ReviewDigest;
  if (Object.keys(old).length === 0) return [];
  return Object.keys(REVIEW_LABELS)
    .filter((k) => (old[k] ?? '') !== (now[k] ?? ''))
    .map((k) => REVIEW_LABELS[k]!);
};

/** Os dados conferidos, por campo. A API guarda só o resumo criptográfico (HMAC) de cada um. */
export function reviewValues(who: {
  readonly parties: PackagePartiesInput;
  readonly beneficiaryPersonId: string;
  readonly people: ReadonlyMap<string, PartyPerson>;
}): Record<string, string> {
  const of = (id: string | null) => (id ? who.people.get(id) : undefined);
  const contractor = of(who.parties.contractorPersonId);
  const beneficiary = of(who.beneficiaryPersonId);
  const debtor = of(who.parties.debtAssumedByPersonId);
  const values: Record<string, string | null | undefined> = {
    'contractor.name': contractor?.documentName,
    'contractor.document': contractor?.document?.open,
    'contractor.contact': contractor?.contact?.value,
    'beneficiary.name': beneficiary?.documentName,
    'beneficiary.birthDate': beneficiary?.birthDate,
    'legalRepresentative.name': of(who.parties.legalRepresentativePersonId)?.documentName,
    'debtAssumedBy.name': debtor?.documentName,
    'debtAssumedBy.document': debtor?.document?.open,
    'debtAssumedBy.contact': debtor?.contact?.value,
  };
  return Object.fromEntries(Object.entries(values).flatMap(([k, v]) => (v ? [[k, v]] : [])));
}
