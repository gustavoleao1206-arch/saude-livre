import { z } from 'zod';
import {
  CepSchema,
  CepValueSchema,
  CnsSchema,
  CnsValueSchema,
  CpfSchema,
  CpfValueSchema,
  isValidCns,
  isValidCpf,
  normalizePhone,
  onlyDigits,
  PhoneNumberSchema,
  PhoneNumberValueSchema,
  UfSchema,
} from './br.js';
import {
  cleanMultilineText,
  cleanText,
  EmailSchema,
  hasNoDuplicates,
  IsoDateTimeSchema,
  nullableFormField,
  searchText,
  UuidSchema,
} from './common.js';
import { InitialConsentInputSchema } from './consents.js';

/*
 * M02 — Pacientes e clientes (contratos 0.3.0). Documento de referência:
 * `.ai/architecture/M02-pacientes-clientes.md` (seções 2.4 e 4). Toda rota exige sessão completa,
 * `X-Unit-Id` e o cabeçalho anti-CSRF, também no GET (seção 3.5).
 *
 * Regras que dependem da data de hoje (idade, menor de idade, pendências) são da API, no fuso da
 * unidade ativa. As funções puras daqui (`ageOn`, `isMinorOn`, `classifyPatientQuery`) servem
 * ao formulário e aos mocks com a mesma regra.
 */

// ---------------------------------------------------------------- limites

/** Resultados de uma busca: sem página seguinte (2.4.9). */
export const PATIENT_SEARCH_MAX_RESULTS = 50;
/** "Últimos cadastros abertos" do próprio usuário (tela inicial). */
export const PATIENT_RECENT_MAX = 20;
/** ADR-0036: tamanhos de página da lista completa (`GET /patients`); o padrão é 50. */
export const PATIENT_LIST_PAGE_SIZES = [25, 50, 100] as const;
export const PATIENT_LIST_DEFAULT_PAGE_SIZE = 50;
/** ADR-0036: letras do filtro pela inicial do nome exibido (sem acento). */
// prettier-ignore
export const PATIENT_LIST_INITIALS = [
  'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
  'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
] as const;
/** Responsáveis ativos por pessoa. */
export const PATIENT_GUARDIANS_MAX = 4;
export const PATIENT_PHONES_MAX = 2;
export const PATIENT_NOTES_MAX = 500;
/** Idade em que a pessoa deixa de ser menor. */
export const ADULT_AGE = 18;
/** Primeiro ano aceito na data de nascimento. */
export const MIN_BIRTH_YEAR = 1900;

// ---------------------------------------------------------------- catálogos

export const PATIENT_SEX = ['female', 'male', 'not_informed'] as const;
export const PatientSexSchema = z.enum(PATIENT_SEX, { error: 'Selecione o sexo' });
export type PatientSex = z.infer<typeof PatientSexSchema>;
export const PATIENT_SEX_LABELS: Record<PatientSex, string> = {
  female: 'Feminino',
  male: 'Masculino',
  not_informed: 'Não informado',
};

export const PatientStatusSchema = z.enum(['active', 'inactive'], { error: 'Selecione a situação' });
export type PatientStatus = z.infer<typeof PatientStatusSchema>;

/**
 * Parentescos (2.4.4). `legalFor` diz quando o vínculo pode ser LEGAL:
 * - `minor`: só de menor de 18 anos (mãe, pai, tutor, guardião judicial);
 * - `curated_adult`: só de maior de idade sob curatela (curador);
 * - `never`: só responsável financeiro (a avó que traz a criança não autoriza por ela).
 */
export const GUARDIAN_RELATIONSHIPS = [
  { code: 'mother', label: 'Mãe', legalFor: 'minor' },
  { code: 'father', label: 'Pai', legalFor: 'minor' },
  { code: 'tutor', label: 'Tutor(a)', legalFor: 'minor' },
  { code: 'judicial_guardian', label: 'Guardião(ã) judicial (guarda)', legalFor: 'minor' },
  { code: 'curator', label: 'Curador(a)', legalFor: 'curated_adult' },
  { code: 'grandparent', label: 'Avó/Avô', legalFor: 'never' },
  { code: 'sibling', label: 'Irmã/Irmão', legalFor: 'never' },
  { code: 'other', label: 'Outro', legalFor: 'never' },
] as const satisfies readonly { code: string; label: string; legalFor: 'minor' | 'curated_adult' | 'never' }[];

export type GuardianRelationship = (typeof GUARDIAN_RELATIONSHIPS)[number]['code'];
export const GUARDIAN_RELATIONSHIP_CODES = GUARDIAN_RELATIONSHIPS.map((r) => r.code) as unknown as readonly [
  GuardianRelationship,
  ...GuardianRelationship[],
];
export const GuardianRelationshipSchema = z.enum(GUARDIAN_RELATIONSHIP_CODES, { error: 'Selecione o parentesco' });
export const GUARDIAN_RELATIONSHIP_LABELS = Object.fromEntries(
  GUARDIAN_RELATIONSHIPS.map((r) => [r.code, r.label]),
) as Record<GuardianRelationship, string>;

const LEGAL_FOR = new Map<string, 'minor' | 'curated_adult' | 'never'>(
  GUARDIAN_RELATIONSHIPS.map((r) => [r.code, r.legalFor]),
);

/** O parentesco pode ser responsável legal de alguém (de menor ou de adulto curatelado)? */
export const canRelationshipBeLegal = (relationship: GuardianRelationship): boolean =>
  LEGAL_FOR.get(relationship) !== 'never';

/**
 * O vínculo legal vale para um dependente com esta idade? Mãe, pai, tutor e guardião só para
 * menor; curador só para maior de idade. Aos 18 anos o vínculo de mãe/pai/tutor/guardião deixa de
 * valer como legal (o histórico fica).
 */
export const isLegalRelationshipValidFor = (relationship: GuardianRelationship, dependentIsMinor: boolean): boolean => {
  const legalFor = LEGAL_FOR.get(relationship);
  return dependentIsMinor ? legalFor === 'minor' : legalFor === 'curated_adult';
};

export const FOREIGN_DOCUMENT_TYPES = ['passport', 'rnm', 'other'] as const;
export const ForeignDocumentTypeSchema = z.enum(FOREIGN_DOCUMENT_TYPES, { error: 'Selecione o tipo do documento' });
export type ForeignDocumentType = z.infer<typeof ForeignDocumentTypeSchema>;
export const FOREIGN_DOCUMENT_TYPE_LABELS: Record<ForeignDocumentType, string> = {
  passport: 'Passaporte',
  rnm: 'RNM/CRNM (Registro Nacional Migratório)',
  other: 'Outro documento',
};

export const INACTIVATION_REASONS = ['duplicate', 'deceased', 'titular_request', 'other'] as const;
export const InactivationReasonSchema = z.enum(INACTIVATION_REASONS, { error: 'Selecione o motivo' });
export type InactivationReason = z.infer<typeof InactivationReasonSchema>;
export const INACTIVATION_REASON_LABELS: Record<InactivationReason, string> = {
  duplicate: 'Cadastro duplicado',
  deceased: 'Óbito',
  titular_request: 'A pedido do titular',
  other: 'Outro motivo',
};

/**
 * Pendências do cadastro (2.4.2): o que falta não bloqueia outras alterações, mas fica em
 * destaque. As exigências valem ao cadastrar e quando o campo é alterado.
 */
export const PATIENT_PENDING_ISSUES = [
  { code: 'cpf_missing', label: 'Sem CPF (nem documento estrangeiro)' },
  { code: 'cpf_pending_minor', label: 'Menor ainda sem CPF' },
  { code: 'phone_missing', label: 'Maior de idade sem telefone' },
  { code: 'birth_date_missing', label: 'Sem data de nascimento' },
  { code: 'sex_missing', label: 'Paciente sem o sexo informado' },
  { code: 'legal_guardian_missing', label: 'Menor sem responsável legal' },
] as const;
export type PatientPendingIssueCode = (typeof PATIENT_PENDING_ISSUES)[number]['code'];
const PENDING_CODES = PATIENT_PENDING_ISSUES.map((p) => p.code) as unknown as readonly [
  PatientPendingIssueCode,
  ...PatientPendingIssueCode[],
];
export const PatientPendingIssueCodeSchema = z.enum(PENDING_CODES);
export const PATIENT_PENDING_ISSUE_LABELS = Object.fromEntries(
  PATIENT_PENDING_ISSUES.map((p) => [p.code, p.label]),
) as Record<PatientPendingIssueCode, string>;
export const PatientPendingIssueSchema = z
  .object({ code: PatientPendingIssueCodeSchema, label: z.string() })
  .meta({ id: 'PatientPendingIssue' });
export type PatientPendingIssue = z.infer<typeof PatientPendingIssueSchema>;

// ---------------------------------------------------------------- datas e idade

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Idade completa em `today` (ambos `AAAA-MM-DD`, já no fuso da unidade). Nascido em 29/02 faz
 * aniversário em 01/03 nos anos não bissextos.
 */
export function ageOn(birthDate: string, today: string): number {
  const b = ISO_DATE.exec(birthDate);
  const t = ISO_DATE.exec(today);
  if (!b || !t) throw new RangeError('Data inválida');
  const [by, bm, bd] = [Number(b[1]), Number(b[2]), Number(b[3])];
  const [ty, tm, td] = [Number(t[1]), Number(t[2]), Number(t[3])];
  const hadBirthday = tm > bm || (tm === bm && td >= bd);
  return ty - by - (hadBirthday ? 0 : 1);
}

/** Menor de 18 anos em `today`. */
export const isMinorOn = (birthDate: string, today: string): boolean => ageOn(birthDate, today) < ADULT_AGE;

/**
 * Data de nascimento de ENTRADA: `AAAA-MM-DD`, a partir de 1900 e não depois de amanhã em UTC
 * (folga para os fusos; a API confere "não futura" no fuso da unidade).
 */
export const BirthDateSchema = z.iso
  .date({ error: 'Data inválida' })
  .refine((v) => Number(v.slice(0, 4)) >= MIN_BIRTH_YEAR, `A data deve ser a partir de ${MIN_BIRTH_YEAR}`)
  .refine((v) => Date.parse(`${v}T00:00:00Z`) <= Date.now() + 86_400_000, 'A data de nascimento não pode ser futura');

/** Data simples (`AAAA-MM-DD`) em respostas. */
export const IsoDateSchema = z.iso.date();

// ---------------------------------------------------------------- nomes

/** Letras (com acento), espaço, apóstrofo (reto ou tipográfico), hífen e ponto. */
const PERSON_NAME_PATTERN = /^[\p{L}\p{M}'’ .-]+$/u;

/**
 * Nome de pessoa de ENTRADA (civil, social ou da mãe): 2 a 150 caracteres, espaços internos
 * únicos, só letras e `' ’ . -`.
 */
export const PersonNameSchema = cleanText(2, 150)
  .overwrite((v) => v.replace(/\s+/g, ' '))
  .regex(PERSON_NAME_PATTERN, 'Use só letras, espaço, apóstrofo, hífen e ponto');

/**
 * Nome normalizado para busca e duplicidade: minúsculas, sem acento, só letras e espaços únicos.
 * A API grava `search_name` com esta função (nome civil + nome social).
 */
export const normalizePersonName = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’.]/g, '')
    .replace(/[^\p{L}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// ---------------------------------------------------------------- documento estrangeiro

const FOREIGN_NUMBER_INPUT = /^[0-9A-Za-z.\s/-]+$/;
/** Número normalizado: maiúsculas, sem espaço, ponto, barra e hífen; 3 a 20 caracteres. */
export const normalizeForeignDocumentNumber = (value: string): string => value.replace(/[.\s/-]/g, '').toUpperCase();

export const ForeignDocumentInputSchema = z
  .object({
    type: ForeignDocumentTypeSchema,
    /** País emissor (ISO 3166-1 alfa-2, ex.: `PT`, `AR`). */
    country: z
      .string({ error: 'Selecione o país' })
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/, 'Selecione o país'),
    number: z
      .string({ error: 'Campo obrigatório' })
      .max(40, { message: 'Número inválido', abort: true })
      .regex(FOREIGN_NUMBER_INPUT, { message: 'Use só letras, números, ponto, barra e hífen', abort: true })
      .overwrite(normalizeForeignDocumentNumber)
      .refine((v) => /^[0-9A-Z]{3,20}$/.test(v), 'O número deve ter de 3 a 20 letras ou números'),
  })
  .meta({ id: 'ForeignDocumentInput' });
export type ForeignDocumentInput = z.infer<typeof ForeignDocumentInputSchema>;

/** Máscara curta do documento estrangeiro: só os 2 últimos caracteres (`•••34`). */
export const maskForeignDocument = (number: string): string => `•••${number.slice(-2)}`;

// ---------------------------------------------------------------- contatos e endereço

export const PhoneInputSchema = z
  .object({ number: PhoneNumberSchema, whatsapp: z.boolean().default(false) })
  .meta({ id: 'PhoneInput' });
export type PhoneInput = z.input<typeof PhoneInputSchema>;

const PhoneListSchema = z
  .array(PhoneInputSchema)
  .max(PATIENT_PHONES_MAX, `Informe no máximo ${PATIENT_PHONES_MAX} telefones`)
  .refine((phones) => hasNoDuplicates(phones.map((p) => p.number)), 'Telefone repetido');

export const AddressInputSchema = z
  .object({
    postalCode: nullableFormField(CepSchema).optional(),
    street: nullableFormField(cleanText(1, 150)).optional(),
    number: nullableFormField(cleanText(1, 20)).optional(),
    complement: nullableFormField(cleanText(1, 80)).optional(),
    district: nullableFormField(cleanText(1, 80)).optional(),
    city: nullableFormField(cleanText(1, 80)).optional(),
    uf: UfSchema.nullable().optional(),
  })
  .meta({ id: 'AddressInput' });
export type AddressInput = z.input<typeof AddressInputSchema>;

// ---------------------------------------------------------------- corpo de pessoa

/**
 * Campos de uma pessoa (2.4.2). As regras entre campos que não dependem da data de hoje estão
 * aqui (`checkPerson`); as que dependem (menor, telefone de maior de idade, "ainda sem CPF" só
 * para menor) são da API.
 */
const personFields = {
  fullName: PersonNameSchema,
  /** Quando houver, é o nome EXIBIDO em todas as telas. */
  socialName: nullableFormField(PersonNameSchema).optional(),
  birthDate: BirthDateSchema.nullable().optional(),
  sex: PatientSexSchema.nullable().optional(),
  motherName: nullableFormField(PersonNameSchema).optional(),
  motherUndeclared: z.boolean().optional(),
  cpf: nullableFormField(CpfSchema).optional(),
  /** "Ainda sem CPF": só para menor sem o número em mãos (decisão 4); gera pendência. */
  cpfPending: z.boolean().optional(),
  cns: nullableFormField(CnsSchema).optional(),
  foreignDocument: ForeignDocumentInputSchema.nullable().optional(),
  phones: PhoneListSchema.optional(),
  email: nullableFormField(EmailSchema).optional(),
  address: AddressInputSchema.nullable().optional(),
  /** Observações ADMINISTRATIVAS (a tela avisa: não registre informações de saúde). */
  notes: nullableFormField(cleanMultilineText(1, PATIENT_NOTES_MAX)).optional(),
};

/** Trava otimista: o `version` lido; outro valor → `resource.version_conflict`. */
const VersionSchema = z.number({ error: 'Campo obrigatório' }).int().min(1);

type PersonDraft = {
  cpf?: string | null | undefined;
  cpfPending?: boolean | undefined;
  foreignDocument?: unknown;
  birthDate?: string | null | undefined;
  motherName?: string | null | undefined;
  motherUndeclared?: boolean | undefined;
};

/**
 * Regras entre campos de uma pessoa, com o caminho do campo (pessoas aninhadas incluídas). Na
 * alteração (`partial`), só compara campos enviados juntos: a API confere o resultado mesclado.
 */
const checkPerson = (
  person: PersonDraft,
  ctx: z.core.$RefinementCtx,
  base: readonly (string | number)[] = [],
  partial = false,
) => {
  const hasCpf = typeof person.cpf === 'string';
  if (hasCpf && person.cpfPending === true) {
    ctx.addIssue({
      code: 'custom',
      path: [...base, 'cpfPending'],
      message: 'Desmarque "ainda sem CPF" ao informar o CPF',
    });
  }
  const birthDateMissing = partial ? person.birthDate === null : !person.birthDate;
  if (person.cpfPending === true && birthDateMissing) {
    ctx.addIssue({
      code: 'custom',
      path: [...base, 'birthDate'],
      message: 'Informe a data de nascimento: "ainda sem CPF" vale só para menor de idade',
    });
  }
  if (person.motherUndeclared === true && typeof person.motherName === 'string') {
    ctx.addIssue({
      code: 'custom',
      path: [...base, 'motherUndeclared'],
      message: 'Desmarque "mãe não declarada" ao informar o nome da mãe',
    });
  }
};

/** Na criação, CPF é obrigatório, salvo documento estrangeiro ou "ainda sem CPF" (decisão 4). */
const checkPersonIdentifierOnCreate = (
  person: PersonDraft,
  ctx: z.core.$RefinementCtx,
  base: readonly (string | number)[] = [],
) => {
  const hasCpf = typeof person.cpf === 'string';
  if (!hasCpf && !person.foreignDocument && person.cpfPending !== true) {
    ctx.addIssue({
      code: 'custom',
      path: [...base, 'cpf'],
      message: 'Informe o CPF (ou o documento estrangeiro; menor sem o número: marque "ainda sem CPF")',
    });
  }
};

/** Pessoa cadastrada junto com outra (responsável novo no mesmo corpo). Sem responsáveis próprios. */
export const NewPersonInputSchema = z
  .object({ ...personFields, isPatient: z.boolean().default(false) })
  .meta({ id: 'NewPersonInput' });
export type NewPersonInput = z.input<typeof NewPersonInputSchema>;

const linkFlags = {
  relationship: GuardianRelationshipSchema,
  isLegal: z.boolean(),
  isFinancial: z.boolean(),
};

type LinkDraft = { relationship?: unknown; isLegal?: unknown; isFinancial?: unknown };

const checkLinkFlags = (link: LinkDraft, ctx: z.core.$RefinementCtx, base: readonly (string | number)[] = []) => {
  if (link.isLegal !== true && link.isFinancial !== true) {
    ctx.addIssue({
      code: 'custom',
      path: [...base, 'isLegal'],
      message: 'Marque responsável legal, financeiro ou os dois',
    });
  }
  const relationship = GuardianRelationshipSchema.safeParse(link.relationship);
  if (link.isLegal === true && relationship.success && !canRelationshipBeLegal(relationship.data)) {
    ctx.addIssue({
      code: 'custom',
      path: [...base, 'isLegal'],
      message: 'Este parentesco só pode ser responsável financeiro',
    });
  }
};

/**
 * Responsável informado no cadastro ou em `POST /patients/:id/guardians`: pessoa já cadastrada
 * (`guardianId`) **ou** cadastrada junto (`newGuardian`).
 */
const guardianInputShape = {
  guardianId: UuidSchema.optional(),
  newGuardian: NewPersonInputSchema.optional(),
  ...linkFlags,
};

type GuardianDraft = LinkDraft & { guardianId?: unknown; newGuardian?: PersonDraft | undefined };

const checkGuardianInput = (g: GuardianDraft, ctx: z.core.$RefinementCtx, base: readonly (string | number)[] = []) => {
  const hasId = typeof g.guardianId === 'string';
  const hasNew = g.newGuardian !== undefined;
  if (hasId === hasNew) {
    ctx.addIssue({
      code: 'custom',
      path: [...base, 'guardianId'],
      message: 'Escolha uma pessoa cadastrada ou cadastre o responsável',
    });
  }
  checkLinkFlags(g, ctx, base);
  if (g.newGuardian) {
    checkPerson(g.newGuardian, ctx, [...base, 'newGuardian']);
    checkPersonIdentifierOnCreate(g.newGuardian, ctx, [...base, 'newGuardian']);
  }
};

export const GuardianInputSchema = z
  .object(guardianInputShape)
  .superRefine((g, ctx) => checkGuardianInput(g, ctx))
  .meta({ id: 'GuardianInput' });
export type GuardianInput = z.input<typeof GuardianInputSchema>;

/** Candidatos de provável duplicidade que o usuário viu e confirmou que são outra pessoa. */
const AcknowledgedDuplicatesSchema = z
  .array(UuidSchema)
  .max(50, 'Use no máximo 50 itens')
  .refine(hasNoDuplicates, 'Item repetido');

/**
 * `POST /patients` (`patients.write`, `Idempotency-Key` obrigatório) → `Patient` (201).
 * - responsáveis existentes ou novos e consentimentos iniciais no mesmo corpo (uma transação);
 * - `acknowledgedDuplicateIds` vale para todas as pessoas novas do corpo (2.4.3);
 * - menor exige ao menos um responsável legal (`patient.guardian_required`).
 */
export const PatientCreateRequestSchema = z
  .object({
    ...personFields,
    isPatient: z.boolean().default(true),
    guardians: z
      .array(GuardianInputSchema)
      .max(PATIENT_GUARDIANS_MAX, `Informe no máximo ${PATIENT_GUARDIANS_MAX} responsáveis`)
      .default([]),
    initialConsents: z
      .array(InitialConsentInputSchema)
      .max(2, 'Informe no máximo um registro por finalidade')
      .default([]),
    acknowledgedDuplicateIds: AcknowledgedDuplicatesSchema.default([]),
  })
  .superRefine((p, ctx) => {
    checkPerson(p, ctx);
    checkPersonIdentifierOnCreate(p, ctx);
    const ids = p.guardians.map((g) => g.guardianId).filter((id): id is string => typeof id === 'string');
    if (!hasNoDuplicates(ids)) {
      ctx.addIssue({ code: 'custom', path: ['guardians'], message: 'Responsável repetido' });
    }
    if (!hasNoDuplicates(p.initialConsents.map((c) => c.purpose))) {
      ctx.addIssue({ code: 'custom', path: ['initialConsents'], message: 'Finalidade repetida' });
    }
    p.initialConsents.forEach((consent, i) => {
      if (consent.givenBy !== 'guardian') return;
      const index = consent.givenByGuardianIndex;
      const guardian = index === undefined ? undefined : p.guardians[index];
      if (!guardian || guardian.isLegal !== true) {
        ctx.addIssue({
          code: 'custom',
          path: ['initialConsents', i, 'givenByGuardianIndex'],
          message: 'Escolha um responsável legal informado neste cadastro',
        });
      }
    });
  })
  .meta({ id: 'PatientCreateRequest' });
export type PatientCreateRequest = z.input<typeof PatientCreateRequestSchema>;
export type PatientCreateRequestParsed = z.output<typeof PatientCreateRequestSchema>;

/**
 * `PATCH /patients/:id` (`patients.write`) → `Patient`. Só os campos enviados mudam; `version`
 * é obrigatório (`resource.version_conflict` se o cadastro mudou). Trocar um identificador exige o
 * número novo completo; `null` remove (a API recusa se a regra de CPF obrigatório ficar violada).
 * Pessoa inativa → `patient.inactive`.
 *
 * `guardians` (0.3.1): vínculos NOVOS gravados na mesma transação. É o caminho quando a nova data
 * de nascimento torna a pessoa menor sem responsável legal (2.4.4: "a mesma alteração precisa trazer
 * o responsável"); `acknowledgedDuplicateIds` vale para os responsáveis novos.
 */
const { fullName: _requiredFullName, ...optionalPersonFields } = personFields;

export const PatientUpdateRequestSchema = z
  .object({
    ...optionalPersonFields,
    fullName: PersonNameSchema.optional(),
    isPatient: z.boolean().optional(),
    guardians: z
      .array(GuardianInputSchema)
      .min(1, 'Informe o responsável')
      .max(PATIENT_GUARDIANS_MAX, `Informe no máximo ${PATIENT_GUARDIANS_MAX} responsáveis`)
      .optional(),
    acknowledgedDuplicateIds: AcknowledgedDuplicatesSchema.optional(),
    version: VersionSchema,
  })
  .superRefine((p, ctx) => {
    const changed = Object.keys(p).filter((k) => k !== 'version' && k !== 'acknowledgedDuplicateIds');
    if (changed.length === 0) {
      ctx.addIssue({ code: 'custom', path: [], message: 'Informe ao menos um campo' });
    }
    checkPerson(p, ctx, [], true);
    const ids = (p.guardians ?? []).map((g) => g.guardianId).filter((id): id is string => typeof id === 'string');
    if (!hasNoDuplicates(ids)) {
      ctx.addIssue({ code: 'custom', path: ['guardians'], message: 'Responsável repetido' });
    }
  })
  .meta({ id: 'PatientUpdateRequest' });
export type PatientUpdateRequest = z.input<typeof PatientUpdateRequestSchema>;
export type PatientUpdateRequestParsed = z.output<typeof PatientUpdateRequestSchema>;

// ---------------------------------------------------------------- busca

export const PATIENT_SEARCH_KINDS = ['name', 'cpf', 'cns', 'foreign_document', 'phone'] as const;
export const PatientSearchKindSchema = z.enum(PATIENT_SEARCH_KINDS);
export type PatientSearchKind = z.infer<typeof PatientSearchKindSchema>;

export type PatientQueryClass =
  | { kind: 'name'; terms: string[] }
  /** 11 dígitos com dígito verificador de CPF válido: busca como CPF **e** como telefone. */
  | { kind: 'cpf_or_phone'; cpf: string; phone: string | null }
  | { kind: 'cns'; cns: string }
  | { kind: 'phone'; phone: string }
  | { kind: 'invalid' };

export const PATIENT_QUERY_HINT = 'Digite ao menos 3 letras do nome, ou o CPF, o CNS ou o telefone completos';

/**
 * Classifica o termo da busca (3.3): nome com ao menos uma palavra de 3+ letras (palavras de 1 letra
 * são ignoradas; cada palavra que fica precisa aparecer),
 * CPF/CNS completos (com dígito verificador válido) ou telefone com DDD. Qualquer outro formato é
 * `invalid` (a API responde `validation_failed` em `query`).
 */
export function classifyPatientQuery(raw: string): PatientQueryClass {
  const query = raw.trim();
  if (/\p{L}/u.test(query)) {
    if (/\d/.test(query)) return { kind: 'invalid' };
    // (0.3.3) Palavras de 1 letra não entram, e ao menos uma palavra tem 3+ letras: "a a a" não
    // vira uma busca que acha quase todo mundo.
    const terms = normalizePersonName(query)
      .split(' ')
      .filter((word) => word.length >= 2);
    return terms.some((word) => word.length >= 3) ? { kind: 'name', terms } : { kind: 'invalid' };
  }
  if (!/^\+?[\d\s().-]+$/.test(query)) return { kind: 'invalid' };
  const digits = onlyDigits(query);
  if (query.startsWith('+')) {
    const phone = normalizePhone(query);
    return phone ? { kind: 'phone', phone } : { kind: 'invalid' };
  }
  if (digits.length === 11 && isValidCpf(digits)) {
    return { kind: 'cpf_or_phone', cpf: digits, phone: normalizePhone(digits) };
  }
  if (digits.length === 15 && isValidCns(digits)) return { kind: 'cns', cns: digits };
  const withCountry = (digits.length === 12 || digits.length === 13) && digits.startsWith('55');
  const phone = normalizePhone(withCountry ? `+${digits}` : digits);
  return phone ? { kind: 'phone', phone } : { kind: 'invalid' };
}

/**
 * `POST /patients/search` (`patients.read`) → `PatientSearchResult`. O termo vai no CORPO, nunca na
 * URL (2.4.8). Informe `query` **ou** `foreignDocument`. Até 50 resultados, sem cursor; limites
 * por usuário (`patient.usage_limit_reached`); auditado com o tipo e a quantidade, nunca o termo.
 */
export const PatientSearchRequestSchema = z
  .object({
    query: searchText(100).optional(),
    foreignDocument: ForeignDocumentInputSchema.optional(),
    /** Filtro opcional (refina nomes comuns). */
    birthDate: BirthDateSchema.optional(),
    includeInactive: z.boolean().default(false),
  })
  .superRefine((q, ctx) => {
    const hasQuery = typeof q.query === 'string' && q.query.length > 0;
    if (hasQuery === (q.foreignDocument !== undefined)) {
      ctx.addIssue({ code: 'custom', path: ['query'], message: PATIENT_QUERY_HINT });
      return;
    }
    if (hasQuery && classifyPatientQuery(q.query as string).kind === 'invalid') {
      ctx.addIssue({ code: 'custom', path: ['query'], message: PATIENT_QUERY_HINT });
    }
  })
  .meta({ id: 'PatientSearchRequest' });
export type PatientSearchRequest = z.input<typeof PatientSearchRequestSchema>;
export type PatientSearchRequestParsed = z.output<typeof PatientSearchRequestSchema>;

// ---------------------------------------------------------------- respostas

const ActorRefSchema = z.object({ userId: UuidSchema, name: z.string() });

/**
 * Item de lista, busca, "últimos abertos" e busca global. Mostra o nome EXIBIDO (social, quando
 * houver) e nunca o nome civil nem o identificador completo.
 */
export const PatientListItemSchema = z
  .object({
    id: UuidSchema,
    displayName: z.string(),
    birthDate: IsoDateSchema.nullable(),
    age: z.number().int().min(0).nullable(),
    isMinor: z.boolean(),
    isPatient: z.boolean(),
    /** `•••.•••.•••-34`. */
    cpfHint: z.string().nullable(),
    registeredUnitName: z.string().nullable(),
    status: PatientStatusSchema,
    hasPendingIssues: z.boolean(),
  })
  .meta({ id: 'PatientListItem' });
export type PatientListItem = z.infer<typeof PatientListItemSchema>;

export const PatientSearchResultSchema = z
  .object({
    items: z.array(PatientListItemSchema),
    /** Havia mais de 50: "Mostrando os 50 mais parecidos; refine a busca". */
    truncated: z.boolean(),
  })
  .meta({ id: 'PatientSearchResult' });
export type PatientSearchResult = z.infer<typeof PatientSearchResultSchema>;

/** `GET /patients/recent` (`patients.read`): os últimos 20 abertos pelo próprio usuário. */
export const PatientRecentListSchema = z
  .object({ items: z.array(PatientListItemSchema) })
  .meta({ id: 'PatientRecentList' });
export type PatientRecentList = z.infer<typeof PatientRecentListSchema>;

/**
 * `GET /patients` (`patients.list`, ADR-0036): a lista completa da rede, em páginas numeradas, pelo nome exibido (sem
 * acento). A URL leva só números, o id da unidade e uma letra, nunca dado pessoal. Cada página conta uma busca no
 * limite de buscas (`patient.usage_limit_reached`) e grava `patient.listed`, sem nomes.
 */
export const PatientListQuerySchema = z.object({
  /** A partir de 1. Uma página além da última volta vazia, com o total. */
  page: z.coerce.number<number>({ error: 'Página inválida' }).int().min(1).max(100_000).default(1),
  pageSize: z.coerce
    .number<number>({ error: 'Tamanho de página inválido' })
    .int()
    .refine((n) => (PATIENT_LIST_PAGE_SIZES as readonly number[]).includes(n), 'Use 25, 50 ou 100 por página')
    .default(PATIENT_LIST_DEFAULT_PAGE_SIZE)
    .describe('25, 50 ou 100 itens por página (padrão 50)'),
  /** Unidade onde a pessoa foi cadastrada (qualquer unidade da rede: o paciente é da rede). */
  registeredUnitId: UuidSchema.optional(),
  /** Inicial do nome exibido, sem acento. */
  initial: z.enum(PATIENT_LIST_INITIALS, { error: 'Use uma letra de A a Z' }).optional(),
  status: z.enum(['active', 'inactive', 'all'], { error: 'Use active, inactive ou all' }).default('active'),
});
/** Tipo de entrada (web/mocks). */
export type PatientListQuery = z.input<typeof PatientListQuerySchema>;
/** Tipo já validado (controller da API). */
export type PatientListQueryParsed = z.output<typeof PatientListQuerySchema>;

export const PatientPageSchema = z
  .object({
    items: z.array(PatientListItemSchema),
    /** Total com os filtros pedidos (todas as páginas). */
    total: z.number().int().min(0),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
  })
  .meta({ id: 'PatientPage' });
export type PatientPage = z.infer<typeof PatientPageSchema>;

// ---------------------------------------------------------------- a lista com a busca junto (ADR-0073)

/**
 * `POST /patients/directory` (`patients.read`) → `PatientDirectoryPage`: a lista e a busca numa consulta só. O termo vai
 * no CORPO, nunca na URL (2.4.8), e procura também pelo responsável com vínculo ativo.
 *
 * - Com `patients.list` na unidade: o termo é opcional, com todas as páginas e o total.
 * - Só com `patients.read`: o termo é obrigatório, com até `PATIENT_SEARCH_MAX_RESULTS`, sem página seguinte (decisão 7
 *   do M02: quem não tem a lista não percorre a base).
 */
export const PatientDirectoryRequestSchema = z
  .object({
    ...PatientListQuerySchema.shape,
    /** Nome, CPF, CNS ou telefone da pessoa ou do responsável. Em branco = sem termo. */
    query: searchText(100).optional(),
  })
  .superRefine((q, ctx) => {
    if (typeof q.query === 'string' && q.query.length > 0 && classifyPatientQuery(q.query).kind === 'invalid') {
      ctx.addIssue({ code: 'custom', path: ['query'], message: PATIENT_QUERY_HINT });
    }
  })
  .meta({ id: 'PatientDirectoryRequest' });
export type PatientDirectoryRequest = z.input<typeof PatientDirectoryRequestSchema>;
export type PatientDirectoryRequestParsed = z.output<typeof PatientDirectoryRequestSchema>;

/**
 * Por que a pessoa apareceu quando o termo não é dela: o responsável com vínculo ativo (`guardian`) ou o nome da mãe
 * escrito na ficha do menor (`mother_on_record`), que não é vínculo nem autoriza nada.
 */
export const PatientGuardianMatchSchema = z
  .discriminatedUnion('source', [
    z.object({
      source: z.literal('guardian'),
      displayName: z.string(),
      relationship: GuardianRelationshipSchema,
      isLegal: z.boolean(),
    }),
    z.object({ source: z.literal('mother_on_record'), displayName: z.string() }),
  ])
  .meta({ id: 'PatientGuardianMatch' });
export type PatientGuardianMatch = z.infer<typeof PatientGuardianMatchSchema>;

export const PatientDirectoryItemSchema = PatientListItemSchema.extend({
  /** As pendências do CADASTRO, com o texto. Nunca pendência clínica. */
  pendingIssues: z.array(PatientPendingIssueSchema),
  /**
   * `false`: alguma conferência não foi feita neste cadastro (o responsável legal de um menor inativo). Sem pendência e
   * sem a conferência completa, a tela mostra "Não informado", e não "Sem pendências".
   */
  pendingIssuesChecked: z.boolean(),
  /** Nulo quando o termo é da própria pessoa, ou sem termo. */
  guardianMatch: PatientGuardianMatchSchema.nullable(),
}).meta({ id: 'PatientDirectoryItem' });
export type PatientDirectoryItem = z.infer<typeof PatientDirectoryItemSchema>;

export const PatientDirectoryPageSchema = z
  .object({
    items: z.array(PatientDirectoryItemSchema),
    /** Total com o termo e os filtros pedidos, da mesma consulta da página. Com `truncated`, só os que vieram. */
    total: z.number().int().min(0),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
    /** Sem `patients.list`: havia mais que o limite da busca. Refine o termo. */
    truncated: z.boolean(),
  })
  .meta({ id: 'PatientDirectoryPage' });
export type PatientDirectoryPage = z.infer<typeof PatientDirectoryPageSchema>;

export const DUPLICATE_REASONS = [
  'cpf',
  'cns',
  'foreign_document',
  'name_and_birth_date',
  'birth_date_and_mother',
] as const;
export const DuplicateReasonSchema = z.enum(DUPLICATE_REASONS);
export type DuplicateReason = z.infer<typeof DuplicateReasonSchema>;
export const DUPLICATE_REASON_LABELS: Record<DuplicateReason, string> = {
  cpf: 'Mesmo CPF',
  cns: 'Mesmo CNS',
  foreign_document: 'Mesmo documento estrangeiro',
  name_and_birth_date: 'Mesmo nome e data de nascimento',
  birth_date_and_mother: 'Mesma data de nascimento, mesma mãe e nome parecido',
};

/** Candidato de duplicidade: só nome exibido, nascimento, máscara curta e unidade de cadastro. */
export const PatientDuplicateCandidateSchema = z
  .object({
    id: UuidSchema,
    displayName: z.string(),
    birthDate: IsoDateSchema.nullable(),
    cpfHint: z.string().nullable(),
    registeredUnitName: z.string().nullable(),
    status: PatientStatusSchema,
    reason: DuplicateReasonSchema,
  })
  .meta({ id: 'PatientDuplicateCandidate' });
export type PatientDuplicateCandidate = z.infer<typeof PatientDuplicateCandidateSchema>;

/**
 * `POST /patients/duplicate-check` (`patients.write`) → `PatientDuplicateCheckResult`. A tela
 * consulta antes de salvar; a API repete a verificação no `POST /patients` e no vínculo com
 * responsável novo. `excludeId` = o próprio cadastro em edição.
 */
export const PatientDuplicateCheckRequestSchema = z
  .object({
    fullName: PersonNameSchema,
    socialName: nullableFormField(PersonNameSchema).optional(),
    birthDate: BirthDateSchema.nullable().optional(),
    motherName: nullableFormField(PersonNameSchema).optional(),
    cpf: nullableFormField(CpfSchema).optional(),
    cns: nullableFormField(CnsSchema).optional(),
    foreignDocument: ForeignDocumentInputSchema.nullable().optional(),
    excludeId: UuidSchema.optional(),
  })
  .meta({ id: 'PatientDuplicateCheckRequest' });
export type PatientDuplicateCheckRequest = z.input<typeof PatientDuplicateCheckRequestSchema>;

export const PatientDuplicateCheckResultSchema = z
  .object({
    /** Mesmo identificador (CPF, CNS ou documento): cadastro bloqueado. */
    exact: PatientDuplicateCandidateSchema.nullable(),
    /** Provável duplicidade: exige confirmação (`acknowledgedDuplicateIds`). */
    possible: z.array(PatientDuplicateCandidateSchema),
  })
  .meta({ id: 'PatientDuplicateCheckResult' });
export type PatientDuplicateCheckResult = z.infer<typeof PatientDuplicateCheckResultSchema>;

// ---------------------------------------------------------------- consulta de CPF (0.7.0, ADR-0012; 0.56.0, ADR-0046)

/** Situação cadastral do CPF na Receita, como a consulta devolve. */
export const CpfSituationSchema = z
  .enum(['regular', 'pending', 'suspended', 'cancelled', 'null', 'deceased'])
  .meta({ id: 'CpfSituation' });
export type CpfSituation = z.infer<typeof CpfSituationSchema>;
export const CPF_SITUATION_LABELS: Record<CpfSituation, string> = {
  regular: 'Regular',
  pending: 'Pendente de regularização',
  suspended: 'Suspensa',
  cancelled: 'Cancelada',
  null: 'Nula',
  deceased: 'Titular falecido',
};

/**
 * De onde veio a resposta: a Assertiva (0.56.0, ADR-0046), a consulta simulada (desenvolvimento, dados fictícios) ou o
 * Serpro (ADR-0012, nunca implementado).
 */
export const CpfLookupSourceSchema = z.enum(['serpro', 'simulated', 'assertiva']).meta({ id: 'CpfLookupSource' });
export type CpfLookupSource = z.infer<typeof CpfLookupSourceSchema>;

/**
 * `POST /patients/cpf-lookup` (`patients.write`): o CPF, no corpo (nunca na URL).
 * (0.56.0, ADR-0046) A consulta é só pelo CPF. A data de nascimento ficou opcional apenas para a aba aberta antes da
 * publicação: a API não a usa nem a envia ao fornecedor, e a tela nova não a manda.
 */
export const PatientCpfLookupRequestSchema = z
  .object({ cpf: CpfSchema, birthDate: BirthDateSchema.optional() })
  .meta({ id: 'PatientCpfLookupRequest' });
export type PatientCpfLookupRequest = z.input<typeof PatientCpfLookupRequestSchema>;

export const PhoneSchema = z.object({ number: PhoneNumberValueSchema, whatsapp: z.boolean() }).meta({ id: 'Phone' });
export type Phone = z.infer<typeof PhoneSchema>;

export const AddressSchema = z
  .object({
    postalCode: CepValueSchema.nullable(),
    street: z.string().nullable(),
    number: z.string().nullable(),
    complement: z.string().nullable(),
    district: z.string().nullable(),
    city: z.string().nullable(),
    uf: UfSchema.nullable(),
  })
  .meta({ id: 'Address' });
export type Address = z.infer<typeof AddressSchema>;

/**
 * Resultado da consulta. `matched: false` quando o CPF não foi encontrado (os demais campos vêm `null` ou vazios). Nada
 * disso é guardado: só o que a pessoa salva no cadastro.
 * - (0.56.0) `birthDate`: a data de nascimento encontrada (`AAAA-MM-DD`), ou `null` quando a fonte não traz uma data
 *   válida. A pessoa confere antes de salvar.
 * - `socialName` e `situation` ficam `null` com a Assertiva, que não os devolve.
 * - (0.58.0, ADR-0047) `motherName`, `phones` e `address`: o nome da mãe, até dois telefones (o telefone e o WhatsApp,
 *   em E.164) e o primeiro endereço da fonte, nos formatos da ficha. A tela preenche só os campos vazios; o que a pessoa
 *   já digitou e for diferente vai para a escolha dela.
 * - (0.59.0, ADR-0048) `sex` e `email`: o sexo (só `female` ou `male`) e o primeiro e-mail válido da fonte. As mesmas
 *   regras da tela valem para os dois; o e-mail, como os telefones, não é preenchido para menor de idade.
 */
export const PatientCpfLookupResultSchema = z
  .object({
    matched: z.boolean(),
    fullName: z.string().nullable(),
    socialName: z.string().nullable(),
    birthDate: IsoDateSchema.nullable(),
    situation: CpfSituationSchema.nullable(),
    /** (ADR-0048) A consulta só devolve feminino ou masculino; o "Não informado" é escolha de quem cadastra. */
    sex: PatientSexSchema.extract(['female', 'male']).nullable(),
    motherName: z.string().nullable(),
    phones: z.array(PhoneSchema).max(PATIENT_PHONES_MAX),
    /** (ADR-0048) Já normalizado como o e-mail do cadastro (minúsculas, até 254 caracteres). */
    email: z.email().max(254).nullable(),
    address: AddressSchema.nullable(),
    source: CpfLookupSourceSchema,
  })
  .meta({ id: 'PatientCpfLookupResult' });
export type PatientCpfLookupResult = z.infer<typeof PatientCpfLookupResultSchema>;

/** Pessoa resumida dentro de um vínculo. */
export const PatientRefSchema = z
  .object({
    id: UuidSchema,
    displayName: z.string(),
    birthDate: IsoDateSchema.nullable(),
    age: z.number().int().min(0).nullable(),
    isMinor: z.boolean(),
    status: PatientStatusSchema,
    cpfHint: z.string().nullable(),
    /** O menor usa o telefone do responsável: a tela mostra os do responsável no vínculo. */
    phones: z.array(PhoneSchema),
  })
  .meta({ id: 'PatientRef' });
export type PatientRef = z.infer<typeof PatientRefSchema>;

export const GuardianLinkSchema = z
  .object({
    /** Id do vínculo (`:linkId`). */
    id: UuidSchema,
    guardian: PatientRefSchema,
    relationship: GuardianRelationshipSchema,
    isLegal: z.boolean(),
    isFinancial: z.boolean(),
    /**
     * O vínculo legal vale hoje (parentesco compatível com a idade do dependente e responsável
     * ativo). Aos 18 anos, mãe/pai/tutor/guardião deixam de valer como legais.
     */
    legalEffective: z.boolean(),
    createdAt: IsoDateTimeSchema,
    endedAt: IsoDateTimeSchema.nullable(),
    endReason: z.string().nullable(),
  })
  .meta({ id: 'GuardianLink' });
export type GuardianLink = z.infer<typeof GuardianLinkSchema>;

/** Vínculo visto do lado do responsável: de quem esta pessoa é responsável. */
export const DependentLinkSchema = z
  .object({
    id: UuidSchema,
    dependent: PatientRefSchema,
    relationship: GuardianRelationshipSchema,
    isLegal: z.boolean(),
    isFinancial: z.boolean(),
    legalEffective: z.boolean(),
  })
  .meta({ id: 'DependentLink' });
export type DependentLink = z.infer<typeof DependentLinkSchema>;

// ---------------------------------------------------------------- a mãe já cadastrada (ADR-0040)

/**
 * Resultado da procura da mãe de um menor sem responsável legal, pelo nome da mãe do cadastro (ADR-0040):
 * - `linkable`: um só cadastro plausível, com data de nascimento, que pode ser ligado;
 * - `mother_not_found`: nenhum cadastro com esse nome;
 * - `ambiguous`: dois ou mais cadastros plausíveis (homônimos): nada é ligado por palpite;
 * - `mother_missing_birth_date`: um só plausível, sem data de nascimento (o responsável legal precisa dela);
 * - `not_eligible`: há cadastro com o nome, mas nenhum serve (inativo, masculino, menor ou idade fora da faixa) ou o
 *   único plausível não pode ser ligado (já é responsável sem ser legal, é dependente do menor ou ele já tem 4).
 */
export const MOTHER_MATCH_OUTCOMES = [
  'linkable',
  'mother_not_found',
  'ambiguous',
  'mother_missing_birth_date',
  'not_eligible',
] as const;
export const MotherMatchOutcomeSchema = z.enum(MOTHER_MATCH_OUTCOMES);
export type MotherMatchOutcome = z.infer<typeof MotherMatchOutcomeSchema>;

export const MOTHER_MATCH_OUTCOME_LABELS: Record<MotherMatchOutcome, string> = {
  linkable: 'Mãe cadastrada encontrada',
  mother_not_found: 'Mãe ainda não cadastrada',
  ambiguous: 'Mais de um cadastro com o nome da mãe',
  mother_missing_birth_date: 'Cadastro da mãe sem data de nascimento',
  not_eligible: 'Cadastro com o nome da mãe que não pode ser responsável',
};

/** A mãe plausível nasceu de 12 a 60 anos antes do menor (com as duas datas informadas). */
export const MOTHER_AGE_GAP_YEARS = { min: 12, max: 60 } as const;

/**
 * `Patient.motherSuggestion`: nulo quando a regra não se aplica (adulto, inativo, já com responsável legal efetivo ou
 * sem o nome da mãe). `mother` vem só em `linkable` e `mother_missing_birth_date`.
 */
export const MotherSuggestionSchema = z
  .object({ outcome: MotherMatchOutcomeSchema, mother: PatientRefSchema.nullable() })
  .meta({ id: 'MotherSuggestion' });
export type MotherSuggestion = z.infer<typeof MotherSuggestionSchema>;

/** O menor ativo, sem responsável legal efetivo e com o nome da mãe, e os vínculos ativos dele. */
export interface MotherMatchChild {
  readonly id: string;
  readonly birthDate: string;
  /** Responsáveis ativos do menor (qualquer vínculo). */
  readonly guardianIds: readonly string[];
  /** De quem o menor é responsável ativo (a mãe não pode ser dependente dele). */
  readonly dependentIds: readonly string[];
}

/** Cadastro com o nome civil (normalizado) igual ao nome da mãe do menor (normalizado). */
export interface MotherCandidate {
  readonly id: string;
  readonly status: string;
  readonly sex: string | null;
  readonly birthDate: string | null;
}

/**
 * Candidata plausível (ADR-0040, decisão 1): ativa, outra pessoa, não masculina, não menor e, com a data de nascimento
 * informada, nascida de 12 a 60 anos antes do menor. Regra única da API e dos mocks do web.
 */
export function isPlausibleMother(child: MotherMatchChild, candidate: MotherCandidate, today: string): boolean {
  if (candidate.id === child.id || candidate.status !== 'active' || candidate.sex === 'male') return false;
  if (candidate.birthDate === null) return true;
  if (isMinorOn(candidate.birthDate, today)) return false;
  const gap = ageOn(candidate.birthDate, child.birthDate);
  return gap >= MOTHER_AGE_GAP_YEARS.min && gap <= MOTHER_AGE_GAP_YEARS.max;
}

/** A mãe provável do menor entre os cadastros com o nome dela. `motherId` só em `linkable` e `mother_missing_birth_date`. */
export function motherMatch(
  child: MotherMatchChild,
  candidates: readonly MotherCandidate[],
  today: string,
): { outcome: MotherMatchOutcome; motherId: string | null } {
  const named = candidates.filter((c) => c.id !== child.id);
  if (named.length === 0) return { outcome: 'mother_not_found', motherId: null };
  const plausible = named.filter((c) => isPlausibleMother(child, c, today));
  if (plausible.length === 0) return { outcome: 'not_eligible', motherId: null };
  if (plausible.length > 1) return { outcome: 'ambiguous', motherId: null };
  const mother = plausible[0]!;
  if (mother.birthDate === null) return { outcome: 'mother_missing_birth_date', motherId: mother.id };
  const blocked =
    child.guardianIds.includes(mother.id) ||
    child.dependentIds.includes(mother.id) ||
    child.guardianIds.length >= PATIENT_GUARDIANS_MAX;
  return blocked ? { outcome: 'not_eligible', motherId: null } : { outcome: 'linkable', motherId: mother.id };
}

export const PatientInactivationSchema = z
  .object({
    reason: InactivationReasonSchema,
    note: z.string().nullable(),
    deceasedOn: IsoDateSchema.nullable(),
    duplicateOfId: UuidSchema.nullable(),
    inactivatedAt: IsoDateTimeSchema,
    inactivatedBy: ActorRefSchema.nullable(),
  })
  .meta({ id: 'PatientInactivation' });
export type PatientInactivation = z.infer<typeof PatientInactivationSchema>;

/**
 * `GET /patients/:id` (grava `patient.viewed` e "últimos abertos"; conta no limite diário) e
 * resposta das escritas. Identificadores só mascarados; o completo sai em
 * `POST /patients/:id/reveal-identifiers`.
 */
export const PatientSchema = PatientListItemSchema.extend({
  fullName: z.string(),
  socialName: z.string().nullable(),
  sex: PatientSexSchema.nullable(),
  motherName: z.string().nullable(),
  motherUndeclared: z.boolean(),
  cpfPending: z.boolean(),
  /** `••• •••• •••• ••34`. */
  cnsHint: z.string().nullable(),
  foreignDocument: z
    .object({ type: ForeignDocumentTypeSchema, country: z.string().regex(/^[A-Z]{2}$/), hint: z.string() })
    .nullable(),
  phones: z.array(PhoneSchema),
  email: z.email().nullable(),
  address: AddressSchema.nullable(),
  notes: z.string().nullable(),
  inactivation: PatientInactivationSchema.nullable(),
  guardians: z.array(GuardianLinkSchema),
  dependents: z.array(DependentLinkSchema),
  endedGuardians: z.array(GuardianLinkSchema),
  pendingIssues: z.array(PatientPendingIssueSchema),
  /** (0.43.0, ADR-0040) A mãe já cadastrada, para o menor sem responsável legal. */
  motherSuggestion: MotherSuggestionSchema.nullable(),
  version: z.number().int().min(1),
  createdAt: IsoDateTimeSchema,
  createdBy: ActorRefSchema.nullable(),
  updatedAt: IsoDateTimeSchema,
  updatedBy: ActorRefSchema.nullable(),
}).meta({ id: 'Patient' });
export type Patient = z.infer<typeof PatientSchema>;

/**
 * `POST /patients/:id/reveal-identifiers` (`patients.identifiers.reveal`) → identificadores
 * completos. `Cache-Control: no-store`, auditado, 30 por hora e 100 por dia por usuário (padrão).
 * A tela guarda o valor só no estado do componente.
 */
export const PatientIdentifiersSchema = z
  .object({
    cpf: CpfValueSchema.nullable(),
    cns: CnsValueSchema.nullable(),
    foreignDocument: z
      .object({ type: ForeignDocumentTypeSchema, country: z.string().regex(/^[A-Z]{2}$/), number: z.string() })
      .nullable(),
  })
  .meta({ id: 'PatientIdentifiers' });
export type PatientIdentifiers = z.infer<typeof PatientIdentifiersSchema>;

// ---------------------------------------------------------------- inativação

/**
 * `POST /patients/:id/inactivate` (`patients.write`) → `Patient`.
 * - `duplicate`: exige `duplicateOfId` (cadastro correto, ativo e diferente); leva identificadores,
 *   vínculos e a interseção dos consentimentos (2.4.7);
 * - `deceased`: exige `deceasedOn`;
 * - `other`: exige `note`.
 */
export const PatientInactivateRequestSchema = z
  .object({
    reason: InactivationReasonSchema,
    note: nullableFormField(cleanMultilineText(3, 500)).optional(),
    deceasedOn: z.iso.date({ error: 'Data inválida' }).nullable().optional(),
    duplicateOfId: UuidSchema.nullable().optional(),
    version: VersionSchema,
  })
  .superRefine((r, ctx) => {
    if (r.reason === 'duplicate' && !r.duplicateOfId) {
      ctx.addIssue({ code: 'custom', path: ['duplicateOfId'], message: 'Escolha o cadastro correto' });
    }
    if (r.reason !== 'duplicate' && r.duplicateOfId) {
      ctx.addIssue({ code: 'custom', path: ['duplicateOfId'], message: 'Só para cadastro duplicado' });
    }
    if (r.reason === 'deceased' && !r.deceasedOn) {
      ctx.addIssue({ code: 'custom', path: ['deceasedOn'], message: 'Informe a data do óbito' });
    }
    if (r.reason !== 'deceased' && r.deceasedOn) {
      ctx.addIssue({ code: 'custom', path: ['deceasedOn'], message: 'Só para óbito' });
    }
    if (r.reason === 'other' && !r.note) {
      ctx.addIssue({ code: 'custom', path: ['note'], message: 'Descreva o motivo' });
    }
  })
  .meta({ id: 'PatientInactivateRequest' });
export type PatientInactivateRequest = z.input<typeof PatientInactivateRequestSchema>;

/** `POST /patients/:id/reactivate` (`patients.write`; óbito só com `patients.write` de rede). */
export const PatientReactivateRequestSchema = z
  .object({ version: VersionSchema })
  .meta({ id: 'PatientReactivateRequest' });
export type PatientReactivateRequest = z.infer<typeof PatientReactivateRequestSchema>;

// ---------------------------------------------------------------- responsáveis

/**
 * `POST /patients/:id/guardians` (`patients.write`, `Idempotency-Key`) → `GuardianLink` (201).
 * Responsável legal só nos parentescos e idades de 2.4.4 (`patient.guardian_invalid`).
 */
export const GuardianLinkRequestSchema = z
  .object({ ...guardianInputShape, acknowledgedDuplicateIds: AcknowledgedDuplicatesSchema.default([]) })
  .superRefine((g, ctx) => checkGuardianInput(g, ctx))
  .meta({ id: 'GuardianLinkRequest' });
export type GuardianLinkRequest = z.input<typeof GuardianLinkRequestSchema>;
export type GuardianLinkRequestParsed = z.output<typeof GuardianLinkRequestSchema>;

/** `PATCH /patients/:id/guardians/:linkId` (`patients.write`) → `GuardianLink`. */
export const GuardianLinkUpdateRequestSchema = z
  .object({
    relationship: GuardianRelationshipSchema.optional(),
    isLegal: z.boolean().optional(),
    isFinancial: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Informe ao menos um campo')
  .meta({ id: 'GuardianLinkUpdateRequest' });
export type GuardianLinkUpdateRequest = z.infer<typeof GuardianLinkUpdateRequestSchema>;

/** `POST /patients/:id/guardians/:linkId/end` (`patients.write`) → `GuardianLink`. */
export const GuardianLinkEndRequestSchema = z
  .object({ reason: cleanText(3, 200) })
  .meta({ id: 'GuardianLinkEndRequest' });
export type GuardianLinkEndRequest = z.infer<typeof GuardianLinkEndRequestSchema>;

// ---------------------------------------------------------------- ligar as mães já cadastradas (ADR-0040)

/** Menores ligados por chamada de `POST /patients/mother-links` (o resto fica para a próxima). */
export const MOTHER_LINKS_PER_REQUEST = 1000;

/**
 * `GET /patients/mother-links/preview` (`admin.data.import` de rede; `patients.write` na unidade ativa) → só
 * contagens, nenhum nome. `minorsWithoutLegalGuardian` = `withoutMotherName` + a soma dos cinco resultados.
 */
export const MotherLinkPreviewSchema = z
  .object({
    /** Menores ativos sem responsável legal efetivo. */
    minorsWithoutLegalGuardian: z.number().int().min(0),
    /** Desses, os sem o nome da mãe (em branco ou "não declarada"). */
    withoutMotherName: z.number().int().min(0),
    linkable: z.number().int().min(0),
    motherNotFound: z.number().int().min(0),
    ambiguous: z.number().int().min(0),
    motherMissingBirthDate: z.number().int().min(0),
    notEligible: z.number().int().min(0),
    checkedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'MotherLinkPreview' });
export type MotherLinkPreview = z.infer<typeof MotherLinkPreviewSchema>;

/**
 * `POST /patients/mother-links` (`Idempotency-Key`). `expectedLinkable` é o `linkable` da prévia que a pessoa viu: se
 * o de agora for outro, `patient.mother_links_changed` (409) e nada é ligado.
 */
export const MotherLinkApplyRequestSchema = z
  .object({ expectedLinkable: z.number().int().min(1, 'Nada a ligar').max(1_000_000) })
  .meta({ id: 'MotherLinkApplyRequest' });
export type MotherLinkApplyRequest = z.infer<typeof MotherLinkApplyRequestSchema>;

/** Vínculos criados (mãe, responsável legal e financeira), os pulados na conferência final e a prévia de depois. */
export const MotherLinkResultSchema = z
  .object({
    linked: z.number().int().min(0),
    skipped: z.number().int().min(0),
    preview: MotherLinkPreviewSchema,
  })
  .meta({ id: 'MotherLinkResult' });
export type MotherLinkResult = z.infer<typeof MotherLinkResultSchema>;

// ---------------------------------------------------------------- sexo pelo primeiro nome (ADR-0069)

/** Cadastros preenchidos por chamada de `POST /patients/sex-backfill` (o resto fica para a próxima). */
export const SEX_BACKFILL_PER_REQUEST = 1000;

/**
 * `GET /patients/sex-backfill/preview` (`admin.data.import` de rede; `patients.write` na unidade ativa) → só
 * contagens, nenhum nome. `withoutSex` = `fillable` + `ambiguousName`, e `fillable` = `female` + `male`.
 */
export const SexBackfillPreviewSchema = z
  .object({
    /** Pacientes ativos com o sexo em branco (a pendência `sex_missing`). "Não informado" não entra: é escolha. */
    withoutSex: z.number().int().min(0),
    /** Desses, os que a rotina preencheria. */
    fillable: z.number().int().min(0),
    female: z.number().int().min(0),
    male: z.number().int().min(0),
    /** Primeiro nome ambíguo ou fora do dicionário: ficam como estão, para o balcão. */
    ambiguousName: z.number().int().min(0),
    checkedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'SexBackfillPreview' });
export type SexBackfillPreview = z.infer<typeof SexBackfillPreviewSchema>;

/**
 * `POST /patients/sex-backfill` (`Idempotency-Key`). `expectedFillable` é o `fillable` da prévia que a pessoa viu: se
 * o de agora for outro, `patient.sex_backfill_changed` (409) e nada é gravado.
 */
export const SexBackfillApplyRequestSchema = z
  .object({ expectedFillable: z.number().int().min(1, 'Nada a preencher').max(1_000_000) })
  .meta({ id: 'SexBackfillApplyRequest' });
export type SexBackfillApplyRequest = z.infer<typeof SexBackfillApplyRequestSchema>;

/** Cadastros preenchidos, os pulados na conferência final (o sexo deixou de estar em branco) e a prévia de depois. */
export const SexBackfillResultSchema = z
  .object({
    filled: z.number().int().min(0),
    skipped: z.number().int().min(0),
    preview: SexBackfillPreviewSchema,
  })
  .meta({ id: 'SexBackfillResult' });
export type SexBackfillResult = z.infer<typeof SexBackfillResultSchema>;
