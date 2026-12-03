import {
  CnsSchema,
  EmailSchema,
  isMinorOn,
  isValidCpf,
  normalizePhone,
  onlyDigits,
  PATIENT_IMPORT_EXCLUSIONS,
  PATIENT_IMPORT_FIELD_WARNINGS,
  PATIENT_IMPORT_REQUIRED_COLUMNS,
  PATIENT_IMPORT_REVIEW_REASONS,
  PATIENT_PHONES_MAX,
  type PatientCreateRequestParsed,
  PatientCreateRequestSchema,
  PersonNameSchema,
} from '@sl/contracts';
import { columnKey } from './csv.js';

/**
 * Conversão de uma linha do relatório de pacientes do SuaERPWeb (MIG-01, ADR-0023). Funções puras: nada de banco e
 * nada de log. O resultado diz o cadastro a criar (ou por que a linha fica de fora), os motivos de revisão e os avisos
 * por campo, sempre como códigos, nunca com os valores.
 *
 * Decisões (28/11/2026): só o cadastro; o enriquecimento da planilha serve só para a lista de revisão, sem gravar o
 * motivo; médico, indicação e "como conheceu" ficam de fora; nomes em maiúsculas viram "Maria da Silva" (D3); o
 * celular antigo sem o 9 ganha o 9 (D4); nenhum telefone é marcado como WhatsApp (D5); sem sexo; o nome da mãe vai no
 * campo próprio, sem cadastrar a mãe; adulto sem CPF válido fica de fora; menor sem CPF entra como "ainda sem CPF";
 * nenhum consentimento é presumido.
 */

export const LEGACY_SOURCE = 'suaerpweb' as const;

/** Colunas do relatório, pela chave de `columnKey` (sem acento, minúscula). */
export const COLUMNS = {
  code: 'clicodigo',
  name: 'clinome',
  birthDate: 'clidatanascimento',
  registeredOn: 'clidatacadastro',
  phone: 'cletelefone',
  mobile: 'clecelular',
  mobile2: 'clecelular2',
  district: 'clebairro',
  city: 'cidnome',
  cpf: 'clicpfcnpj',
  cns: 'clicartaosus',
  motherName: 'clinomemae',
  email: 'cliemail',
} as const;
export const REQUIRED_COLUMNS = PATIENT_IMPORT_REQUIRED_COLUMNS;

/** Por que a linha não vira cadastro (os códigos vêm dos contratos: a tela da importação mostra os rótulos). */
export const EXCLUSIONS = PATIENT_IMPORT_EXCLUSIONS;
export type Exclusion = (typeof EXCLUSIONS)[number];

/** O que a recepção confere depois (o cadastro entra, menos nas exclusões). */
export const REVIEW_REASONS = PATIENT_IMPORT_REVIEW_REASONS;
export type ReviewReason = (typeof REVIEW_REASONS)[number];

/** Campo descartado por estar inválido (o cadastro entra sem ele). */
export const FIELD_WARNINGS = PATIENT_IMPORT_FIELD_WARNINGS;
export type FieldWarning = (typeof FIELD_WARNINGS)[number];

export interface MappedRow {
  readonly line: number;
  readonly code: string | null;
  readonly registeredOn: string | null;
  readonly minor: boolean;
  /** O corpo do cadastro, já validado pelo esquema da API; nulo quando a linha fica de fora. */
  readonly input: PatientCreateRequestParsed | null;
  readonly exclusion: Exclusion | null;
  readonly review: ReviewReason[];
  readonly warnings: FieldWarning[];
}

const PARTICLES = new Set(['da', 'de', 'do', 'das', 'dos', 'e', 'di', 'du']);

/** D3: "MARIA DA SILVA" → "Maria da Silva". Nome já com minúsculas fica como veio. */
export function titleCaseName(raw: string): string {
  const name = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (name !== name.toUpperCase()) return name;
  return name
    .toLowerCase()
    .split(' ')
    .map((word, i) =>
      i > 0 && PARTICLES.has(word)
        ? word
        : word.replace(/(^|[-'’])(\p{L})/gu, (_m, sep: string, ch: string) => sep + ch.toUpperCase()),
    )
    .join(' ');
}

const pad = (n: number) => String(n).padStart(2, '0');
const isoOf = (y: number, m: number, d: number): string | null => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
    ? `${String(y)}-${pad(m)}-${pad(d)}`
    : null;
};

/**
 * Data em dd/mm/aaaa (com ou sem hora), aaaa-mm-dd ou número de série do Excel (com a fração da hora, como vem da
 * célula de data e hora no XLSX); outra coisa é nula.
 */
export function parseLegacyDate(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:\s.*)?$/.exec(v);
  if (m) return isoOf(Number(m[3]), Number(m[2]), Number(m[1]));
  m = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(v);
  if (m) return isoOf(Number(m[1]), Number(m[2]), Number(m[3]));
  if (/^\d{4,5}(?:\.\d+)?$/.test(v)) {
    const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(v)) * 86_400_000);
    return isoOf(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
  }
  return null;
}

/** CPF com os zeros à esquerda que o Excel tira; notação científica ou CNPJ não servem. */
export function legacyCpf(raw: string): { cpf: string | null; present: boolean } {
  const v = raw.trim();
  if (!v) return { cpf: null, present: false };
  if (/e\+?\d/i.test(v)) return { cpf: null, present: true };
  const digits = onlyDigits(v);
  const cpf = digits.length >= 9 && digits.length <= 11 ? digits.padStart(11, '0') : digits;
  return { cpf: cpf.length === 11 && isValidCpf(cpf) ? cpf : null, present: digits.length > 0 };
}

/** Telefone em E.164: tira o 0 de operadora e o 55; D4: celular antigo de 8 dígitos ganha o 9. */
export function legacyPhone(raw: string): string | null {
  let digits = onlyDigits(raw);
  if (!digits) return null;
  digits = digits.replace(/^0+/, '');
  if (digits.startsWith('55') && digits.length >= 12) digits = digits.slice(2);
  if (digits.length === 10 && /[6-9]/.test(digits[2]!)) digits = `${digits.slice(0, 2)}9${digits.slice(2)}`;
  return normalizePhone(digits);
}

const valueKey = (v: string) => columnKey(v);
/**
 * "Não confere" só pela resposta inteira ("Não", "N") ou por um começo que diga isso. Um "Não consultado" não é
 * divergência: a planilha enriquecida usa "NÃO CONSULTADO — menor de 12 anos" na conferência do nome.
 */
const NEGATIVE = /^(n|nao|false|0)$|^(nao confere|nao bate|diverg|diferente|incorret)/;
/** Sem conferência: a pessoa não foi consultada ou o serviço não trouxe dados. Não é motivo de revisão. */
const NOT_CHECKED = /(nao consultad|nao verificad|sem dados|sem consulta)/;
/**
 * Situação do CPF na Receita que pede conferência. A lista é positiva: a coluna "Situação do CPF" da planilha
 * enriquecida diz se o número estava bem escrito ("OK", "Corrigido (zeros à esquerda)"), e isso não é irregular.
 */
const CPF_IRREGULAR = /(irregular|suspens|cancelad|nul[ao]\b|falecid|pendente)/;

/** Motivos de revisão pelo enriquecimento da planilha (colunas achadas pelo nome; o valor não é guardado). */
export function enrichmentReasons(values: ReadonlyMap<string, string>): ReviewReason[] {
  const reasons = new Set<ReviewReason>();
  for (const [column, raw] of values) {
    const v = valueKey(raw);
    if (!v || NOT_CHECKED.test(v)) continue;
    if (column.includes('obito') && /^(s|sim|true|1|x|provavel|confirmad)/.test(v)) reasons.add('obito_provavel');
    if ((column.includes('situacao do cpf') || column.includes('situacao cadastral')) && CPF_IRREGULAR.test(v)) {
      reasons.add('cpf_situacao_receita');
    }
    if (column.includes('nascimento confere') && NEGATIVE.test(v)) reasons.add('nascimento_diverge_receita');
    if (column.includes('conferencia do nome') && (NEGATIVE.test(v) || v.includes('diverg'))) {
      reasons.add('nome_diverge_receita');
    }
  }
  return [...reasons];
}

/** Uma linha do relatório no corpo do cadastro (`today` é o dia da unidade, para saber quem é menor). */
export function mapLegacyRow(line: number, values: ReadonlyMap<string, string>, today: string): MappedRow {
  const get = (c: string) => values.get(c) ?? '';
  const warnings = new Set<FieldWarning>();
  const review = new Set<ReviewReason>(enrichmentReasons(values));
  const code = get(COLUMNS.code).replace(/\s+/g, '') || null;
  const registeredRaw = get(COLUMNS.registeredOn);
  const registeredOn = parseLegacyDate(registeredRaw);
  if (registeredRaw && !registeredOn) warnings.add('cadastro_desde');
  const out = (exclusion: Exclusion, minor = false): MappedRow => ({
    line,
    code,
    registeredOn,
    minor,
    input: null,
    exclusion,
    review: [...review],
    warnings: [...warnings],
  });
  if (!code || code.length > 40) return out('sem_codigo');

  const fullName = PersonNameSchema.safeParse(titleCaseName(get(COLUMNS.name)));
  if (!fullName.success) return out('nome_invalido');

  const birthRaw = get(COLUMNS.birthDate);
  let birthDate = parseLegacyDate(birthRaw);
  if (birthDate && (birthDate > today || birthDate < '1900-01-01')) birthDate = null;
  if (birthRaw && !birthDate) warnings.add('nascimento');
  const minor = birthDate !== null && isMinorOn(birthDate, today);

  const { cpf, present: cpfPresent } = legacyCpf(get(COLUMNS.cpf));
  if (!cpf) {
    if (!birthDate) return out('sem_cpf_e_sem_nascimento');
    if (!minor) return out(cpfPresent ? 'adulto_cpf_invalido' : 'adulto_sem_cpf');
    if (cpfPresent) review.add('menor_cpf_invalido');
  }

  const phones: string[] = [];
  for (const column of [COLUMNS.mobile, COLUMNS.mobile2, COLUMNS.phone]) {
    const raw = get(column);
    if (!raw) continue;
    const phone = legacyPhone(raw);
    if (!phone) warnings.add('telefone');
    else if (!phones.includes(phone) && phones.length < PATIENT_PHONES_MAX) phones.push(phone);
  }
  if (!minor && phones.length === 0) review.add('adulto_sem_telefone');

  const optional = <T>(column: string, warning: FieldWarning, parse: (raw: string) => T | null): T | null => {
    const raw = get(column);
    if (!raw) return null;
    const value = parse(raw);
    if (value === null) warnings.add(warning);
    return value;
  };
  const cns = optional(COLUMNS.cns, 'cartao_sus', (raw) => {
    const r = CnsSchema.safeParse(onlyDigits(raw));
    return r.success ? r.data : null;
  });
  const email = optional(COLUMNS.email, 'email', (raw) => {
    const r = EmailSchema.safeParse(raw);
    return r.success ? r.data : null;
  });
  const motherName = optional(COLUMNS.motherName, 'nome_mae', (raw) => {
    const r = PersonNameSchema.safeParse(titleCaseName(raw));
    return r.success ? r.data : null;
  });
  const text = (column: string, warning: FieldWarning) =>
    optional(column, warning, (raw) => {
      const v = raw.replace(/\s+/g, ' ').trim();
      return v.length <= 80 ? titleCaseName(v) : null;
    });
  const district = text(COLUMNS.district, 'bairro');
  const city = text(COLUMNS.city, 'cidade');

  const parsed = PatientCreateRequestSchema.safeParse({
    fullName: fullName.data,
    birthDate,
    sex: null,
    motherName,
    cpf,
    cpfPending: cpf ? undefined : true,
    cns,
    phones: phones.map((number) => ({ number, whatsapp: false })),
    email,
    address: district || city ? { district, city } : null,
    isPatient: true,
    guardians: [],
    initialConsents: [],
    acknowledgedDuplicateIds: [],
  });
  if (!parsed.success) return out('dados_invalidos', minor);
  return {
    line,
    code,
    registeredOn,
    minor,
    input: parsed.data,
    exclusion: null,
    review: [...review],
    warnings: [...warnings],
  };
}
