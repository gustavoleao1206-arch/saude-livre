import {
  ADULT_AGE,
  ageOn,
  CONSENT_CHANNELS,
  type ConsentChannel,
  type ConsentPurpose,
  type ConsentStatus,
  type ContactBlockReason,
  type DuplicateReason,
  type GuardianRelationship,
  isLegalRelationshipValidFor,
  normalizePersonName,
  PATIENT_PENDING_ISSUE_LABELS,
  type PatientPendingIssue,
  type PatientPendingIssueCode,
  CONSENT_PURPOSES,
} from '@sl/contracts';
import type { ProblemFieldError } from '../../core/errors/problem.exception.js';

/*
 * Regras de domínio do M02 (seção 2.4) em funções puras, testadas sem banco: idade e "hoje" no
 * fuso da unidade, papéis e campos exigidos, pendências, vínculo legal efetivo, provável
 * duplicidade e estado dos consentimentos ("pode contatar?").
 */

// ---------------------------------------------------------------- datas e idade

/** "Hoje" (`AAAA-MM-DD`) no fuso IANA da unidade. */
export function todayIn(timezone: string, now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(now)
    .slice(0, 10);
}

/** Coluna `date` do Postgres (meia-noite UTC no Prisma) → `AAAA-MM-DD`. */
export const isoDateOf = (value: Date | null | undefined): string | null =>
  value ? value.toISOString().slice(0, 10) : null;

/** `AAAA-MM-DD` → valor para coluna `date`. */
export const dateColumn = (value: string): Date => new Date(`${value}T00:00:00.000Z`);

export interface AgeFacts {
  readonly age: number | null;
  /** Sem data de nascimento, a pessoa é tratada como maior de idade (exige telefone, não aceita "ainda sem CPF"). */
  readonly isMinor: boolean;
}

export function ageFacts(birthDate: string | null, today: string): AgeFacts {
  if (!birthDate) return { age: null, isMinor: false };
  const age = Math.max(0, ageOn(birthDate, today));
  return { age, isMinor: age < ADULT_AGE };
}

// ---------------------------------------------------------------- nomes

/** Nome exibido: o social, quando houver (2.4.2). */
export const displayNameOf = (p: { fullName: string; socialName: string | null }): string => p.socialName ?? p.fullName;

/** Colunas derivadas do nome (busca, duplicidade): sempre calculadas aqui, nunca vindas do cliente. */
export function nameColumns(p: { fullName: string; socialName: string | null; motherName: string | null }): {
  nameKey: string;
  searchName: string;
  motherKey: string | null;
} {
  const nameKey = normalizePersonName(p.fullName);
  const social = p.socialName ? normalizePersonName(p.socialName) : '';
  return {
    nameKey,
    searchName: social && social !== nameKey ? `${nameKey} ${social}` : nameKey,
    motherKey: p.motherName ? normalizePersonName(p.motherName) : null,
  };
}

const wordsOf = (normalized: string): Set<string> => new Set(normalized.split(' ').filter((w) => w.length >= 3));

/** "Nome parecido" (2.4.3): ao menos uma palavra de 3+ letras em comum nos nomes normalizados. */
export function sharesNameWord(a: string, b: string): boolean {
  const left = wordsOf(a);
  for (const word of wordsOf(b)) if (left.has(word)) return true;
  return false;
}

// ---------------------------------------------------------------- provável duplicidade

export interface DuplicateProbe {
  readonly nameKey: string;
  readonly birthDate: string | null;
  readonly motherKey: string | null;
}

/**
 * Motivo da provável duplicidade entre a pessoa nova e um cadastro existente (sem o mesmo
 * identificador), ou `null`:
 * - mesmo nome civil normalizado e mesma data de nascimento;
 * - mesma data, mesma mãe e nome parecido (gêmeos com nomes parecidos caem aqui e só pedem
 *   confirmação).
 */
export function possibleDuplicateReason(probe: DuplicateProbe, other: DuplicateProbe): DuplicateReason | null {
  if (!probe.birthDate || probe.birthDate !== other.birthDate) return null;
  if (probe.nameKey === other.nameKey) return 'name_and_birth_date';
  if (probe.motherKey && probe.motherKey === other.motherKey && sharesNameWord(probe.nameKey, other.nameKey)) {
    return 'birth_date_and_mother';
  }
  return null;
}

// ---------------------------------------------------------------- vínculos

export interface LinkFacts {
  readonly relationship: GuardianRelationship;
  readonly isLegal: boolean;
  readonly guardianActive: boolean;
}

/**
 * O vínculo legal vale hoje: marcado como legal, parentesco compatível com a idade do dependente
 * (mãe/pai/tutor/guardião só de menor; curador só de maior) e responsável ativo.
 */
export const isLegalEffective = (link: LinkFacts, dependentIsMinor: boolean): boolean =>
  link.isLegal && link.guardianActive && isLegalRelationshipValidFor(link.relationship, dependentIsMinor);

// ---------------------------------------------------------------- a mãe já cadastrada (ADR-0040)

// A regra da mãe provável mora nos contratos: a API e os mocks do web usam a mesma.
export { isPlausibleMother, type MotherCandidate, type MotherMatchChild, motherMatch } from '@sl/contracts';

// ---------------------------------------------------------------- campos por papel

/** A pessoa como fica depois da operação (criação, ou alteração mesclada com o gravado). */
export interface PersonState {
  readonly isPatient: boolean;
  readonly birthDate: string | null;
  readonly sex: string | null;
  readonly hasCpf: boolean;
  readonly cpfPending: boolean;
  readonly hasForeignDocument: boolean;
  readonly phoneCount: number;
}

/** Campos que a operação mudou (na criação, todos). */
export type PersonField =
  | 'isPatient'
  | 'fullName'
  | 'socialName'
  | 'birthDate'
  | 'sex'
  | 'motherName'
  | 'motherUndeclared'
  | 'cpf'
  | 'cpfPending'
  | 'cns'
  | 'foreignDocument'
  | 'phones'
  | 'email'
  | 'address'
  | 'notes';

export interface RoleContext {
  readonly today: string;
  /** Responsável legal (de alguém, ou sendo vinculado como legal agora): exige data de nascimento. */
  readonly isLegalGuardian: boolean;
  /** `null` = criação (todas as exigências valem). */
  readonly changed: ReadonlySet<PersonField> | null;
  /** Prefixo do caminho (`guardians.0.newGuardian.`) para as pessoas aninhadas. */
  readonly base?: string;
}

/**
 * Exigências de 2.4.2 que dependem do papel e da data de hoje, como erros por campo
 * (`validation_failed`). Valem ao cadastrar e quando o campo é alterado; o que falta num cadastro
 * antigo vira pendência, sem bloquear outras alterações.
 */
export function roleFieldErrors(person: PersonState, ctx: RoleContext): ProblemFieldError[] {
  const base = ctx.base ?? '';
  const touched = (...fields: PersonField[]) => ctx.changed === null || fields.some((f) => ctx.changed!.has(f));
  const errors: ProblemFieldError[] = [];
  const facts = ageFacts(person.birthDate, ctx.today);

  if (person.birthDate && person.birthDate > ctx.today && touched('birthDate')) {
    errors.push({ path: `${base}birthDate`, message: 'A data de nascimento não pode ser futura' });
  }
  if (!person.birthDate && touched('birthDate', 'isPatient') && (person.isPatient || ctx.isLegalGuardian)) {
    errors.push({
      path: `${base}birthDate`,
      message: person.isPatient
        ? 'Informe a data de nascimento do paciente'
        : 'Informe a data de nascimento do responsável legal',
    });
  }
  if (person.isPatient && !person.sex && touched('sex', 'isPatient')) {
    errors.push({ path: `${base}sex`, message: 'Selecione o sexo do paciente' });
  }
  if (person.cpfPending && !facts.isMinor && touched('cpfPending', 'birthDate')) {
    errors.push({ path: `${base}cpfPending`, message: '"Ainda sem CPF" vale só para menor de idade' });
  }
  if (
    !person.hasCpf &&
    !person.hasForeignDocument &&
    !person.cpfPending &&
    touched('cpf', 'cpfPending', 'foreignDocument')
  ) {
    errors.push({
      path: `${base}cpf`,
      message: 'Informe o CPF (ou o documento estrangeiro; menor sem o número: marque "ainda sem CPF")',
    });
  }
  if (!facts.isMinor && person.phoneCount === 0 && touched('phones', 'birthDate')) {
    errors.push({ path: `${base}phones`, message: 'Informe ao menos um telefone (obrigatório para maior de idade)' });
  }
  return errors;
}

// ---------------------------------------------------------------- pendências

export interface PendingFacts extends PersonState {
  readonly active: boolean;
  readonly hasEffectiveLegalGuardian: boolean;
}

/** Pendências do cadastro (2.4.2 e 2.4.4), calculadas a cada leitura. */
export function pendingIssuesOf(p: PendingFacts, today: string): PatientPendingIssue[] {
  const facts = ageFacts(p.birthDate, today);
  const codes: PatientPendingIssueCode[] = [];
  if (!p.hasCpf && !p.hasForeignDocument) {
    // "Ainda sem CPF" de quem fez 18 anos vira "sem CPF".
    codes.push(p.cpfPending && facts.isMinor ? 'cpf_pending_minor' : 'cpf_missing');
  }
  if (!facts.isMinor && p.phoneCount === 0) codes.push('phone_missing');
  if (p.isPatient && !p.birthDate) codes.push('birth_date_missing');
  if (p.isPatient && !p.sex) codes.push('sex_missing');
  if (p.active && facts.isMinor && !p.hasEffectiveLegalGuardian) codes.push('legal_guardian_missing');
  return codes.map((code) => ({ code, label: PATIENT_PENDING_ISSUE_LABELS[code] }));
}

/**
 * A conferência das pendências foi completa? O responsável legal só é conferido no cadastro ativo: do menor inativo sem
 * outra pendência não se pode dizer "sem pendências" (ADR-0073).
 */
export const pendingFullyChecked = (p: { active: boolean; birthDate: string | null }, today: string): boolean =>
  p.active || !ageFacts(p.birthDate, today).isMinor;

// ---------------------------------------------------------------- consentimentos

export interface LatestConsent {
  readonly channels: readonly ConsentChannel[];
  readonly givenBy: 'self' | 'guardian';
  readonly givenByGuardianId: string | null;
  readonly recordedAt: Date;
  /** Termo e forma do último registro (repetidos na unificação de duplicados). */
  readonly termId?: string | null;
  readonly method?: string;
}

export interface ContactFacts {
  /** Algum telefone (WhatsApp exige um marcado como WhatsApp). */
  readonly phone: boolean;
  readonly whatsapp: boolean;
  readonly email: boolean;
}

export interface ConsentFacts {
  readonly active: boolean;
  readonly isMinor: boolean;
  /** Responsáveis com vínculo legal efetivo hoje. */
  readonly effectiveLegalGuardianIds: ReadonlySet<string>;
  /** Contatos da pessoa somados, no menor, aos dos responsáveis legais efetivos. */
  readonly contact: ContactFacts;
}

const hasContactFor = (channel: ConsentChannel, contact: ContactFacts): boolean => {
  if (channel === 'email') return contact.email;
  if (channel === 'whatsapp') return contact.whatsapp;
  return contact.phone;
};

/** Quem autorizou ainda vale (2.4.5): o titular maior de idade, ou um responsável legal efetivo do menor. */
export function giverStillValid(latest: LatestConsent, facts: ConsentFacts): boolean {
  if (latest.givenBy === 'self') return !facts.isMinor;
  return latest.givenByGuardianId !== null && facts.effectiveLegalGuardianIds.has(latest.givenByGuardianId);
}

/**
 * O registro da finalidade decide os canais (ADR-0043): a pessoa pediu para não receber (registro vazio,
 * sempre respeitado), ou um registro com canais feito por quem ainda vale. Sem isso, vale o cadastro.
 */
export function recordApplies(latest: LatestConsent | undefined, facts: ConsentFacts): latest is LatestConsent {
  if (!latest) return false;
  return latest.channels.length === 0 || giverStillValid(latest, facts);
}

/**
 * Canais autorizados de uma finalidade (ADR-0043, 06/12/2026: o cadastro autoriza a comunicação):
 * - sem registro: todos os canais (o paciente, ao se cadastrar, já autoriza);
 * - último registro vazio: nenhum (pediu para não receber, no CRM ou no atendimento);
 * - último registro com canais, de quem ainda vale: os canais dele;
 * - último registro com canais de quem não vale mais (o responsável, depois dos 18): volta ao cadastro.
 */
export function authorizedChannels(latest: LatestConsent | undefined, facts: ConsentFacts): readonly ConsentChannel[] {
  return recordApplies(latest, facts) ? latest.channels : CONSENT_CHANNELS;
}

/**
 * Estado atual por finalidade × canal com o "pode contatar?" único do backend (usado pelo M07 e
 * pelo M11). Sim só se: canal autorizado (pelo cadastro ou pelo último registro, `authorizedChannels`),
 * pessoa ativa e contato presente. `giver_no_longer_valid` não acontece mais (ADR-0043).
 */
export function consentStatuses(
  latestByPurpose: ReadonlyMap<ConsentPurpose, LatestConsent>,
  facts: ConsentFacts,
): ConsentStatus[] {
  return CONSENT_PURPOSES.flatMap((purpose) => {
    const latest = latestByPurpose.get(purpose);
    const allowed = authorizedChannels(latest, facts);
    return CONSENT_CHANNELS.map((channel): ConsentStatus => {
      const authorized = allowed.includes(channel);
      let blockedBy: ContactBlockReason | null = null;
      if (!facts.active) blockedBy = 'inactive';
      else if (!authorized) blockedBy = 'not_authorized';
      else if (!hasContactFor(channel, facts.contact)) blockedBy = 'no_contact';
      return {
        purpose,
        channel,
        authorized,
        canContact: blockedBy === null,
        blockedBy,
        since: latest ? latest.recordedAt.toISOString() : null,
      };
    });
  });
}

/** "Pode contatar?" para uma finalidade e um canal (M07 e M11). */
export function canContact(
  latestByPurpose: ReadonlyMap<ConsentPurpose, LatestConsent>,
  facts: ConsentFacts,
  purpose: ConsentPurpose,
  channel: ConsentChannel,
): boolean {
  return consentStatuses(latestByPurpose, facts).some(
    (s) => s.purpose === purpose && s.channel === channel && s.canContact,
  );
}

/** Canais em ordem de catálogo e sem repetição. */
export const orderedChannels = (channels: Iterable<ConsentChannel>): ConsentChannel[] => {
  const set = new Set(channels);
  return CONSENT_CHANNELS.filter((c) => set.has(c));
};

/** O novo conjunto só retira canais do atual (revogação, total ou parcial). */
export const isRevocation = (next: readonly ConsentChannel[], current: readonly ConsentChannel[]): boolean =>
  next.every((c) => current.includes(c));

/**
 * Unificação de duplicados (2.4.7, ADR-0043): o correto fica com os canais comuns aos dois cadastros, e
 * cadastro sem registro vale por todos os canais. Nunca amplia, e um "não quero receber" nunca se perde.
 * Devolve o conjunto a gravar no correto, ou `null` se nada muda (o duplicado sem registro, ou a interseção
 * igual ao que o correto já tem).
 */
export function mergedChannels(
  duplicate: LatestConsent | undefined,
  target: LatestConsent | undefined,
): ConsentChannel[] | null {
  if (!duplicate) return null;
  const current = target?.channels ?? CONSENT_CHANNELS;
  const common = orderedChannels(current.filter((c) => duplicate.channels.includes(c)));
  return common.length === current.length ? null : common;
}
