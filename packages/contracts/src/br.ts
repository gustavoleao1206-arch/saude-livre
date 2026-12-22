import { z } from 'zod';

/** Remove tudo que não for dígito (use só onde a entrada é numérica por definição, ex.: CNES). */
export const onlyDigits = (value: string): string => value.replace(/\D/g, '');

// ---------------------------------------------------------------- CNPJ (numérico e alfanumérico)

/**
 * Caracteres aceitos na ENTRADA do CNPJ: letras, dígitos e a máscara (`.`, `/`, `-`, espaços).
 * Qualquer outro caractere invalida o valor — não "extraímos dígitos" de texto arbitrário.
 */
const CNPJ_INPUT_PATTERN = /^[0-9A-Za-z./\s-]+$/;
/** Forma normalizada: 12 posições alfanuméricas (raiz + ordem) e 2 dígitos verificadores. */
export const CNPJ_NORMALIZED_PATTERN = /^[0-9A-Z]{12}\d{2}$/;

/**
 * Normaliza o CNPJ: remove a máscara (`.`, `/`, `-` e espaços) e converte para maiúsculas.
 * Não remove outros caracteres — o resultado só é um CNPJ se casar com `CNPJ_NORMALIZED_PATTERN`.
 * Use também na máscara do formulário.
 */
export const normalizeCnpj = (value: string): string => value.replace(/[./\s-]/g, '').toUpperCase();

const CNPJ_W1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
const CNPJ_W2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

/** Dígito verificador: valor de cada caractere = código ASCII − 48 (dígitos valem 0–9, 'A' vale 17). */
const cnpjCheckDigit = (base: string, weights: readonly number[]): number => {
  const sum = weights.reduce((acc, w, i) => acc + (base.charCodeAt(i) - 48) * w, 0);
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
};

/**
 * Valida CNPJ numérico ou alfanumérico (IN RFB nº 2.229/2024, emitido desde julho de 2026):
 * 12 primeiros caracteres em [0-9A-Z], 2 dígitos verificadores numéricos, módulo 11 com os
 * pesos de sempre e valor de cada caractere = ASCII − 48. Aceita com ou sem máscara.
 */
export function isValidCnpj(value: string): boolean {
  if (!CNPJ_INPUT_PATTERN.test(value)) return false;
  const cnpj = normalizeCnpj(value);
  if (!CNPJ_NORMALIZED_PATTERN.test(cnpj) || /^(.)\1{13}$/.test(cnpj)) return false;
  const base = cnpj.slice(0, 12);
  const d1 = cnpjCheckDigit(base, CNPJ_W1);
  const d2 = cnpjCheckDigit(base + String(d1), CNPJ_W2);
  return cnpj.endsWith(`${d1}${d2}`);
}

/** Formata CNPJ (numérico ou alfanumérico) como `XX.XXX.XXX/XXXX-00`; devolve normalizado se incompleto. */
export const formatCnpj = (value: string): string =>
  normalizeCnpj(value).replace(/^([0-9A-Z]{2})([0-9A-Z]{3})([0-9A-Z]{3})([0-9A-Z]{4})(\d{2})$/, '$1.$2.$3/$4-$5');

export const CNPJ_ESTABLISHMENT_LABELS = { head_office: 'Matriz', branch: 'Filial' } as const;
export type CnpjEstablishment = keyof typeof CNPJ_ESTABLISHMENT_LABELS;

/**
 * Matriz ou filial, pelo número de ordem do CNPJ (posições 9 a 12): `0001` é a matriz desde a inscrição. Só identifica o
 * estabelecimento na tela. A empresa que mudou a matriz de endereço para uma filial é exceção que o número não mostra.
 */
export const cnpjEstablishment = (cnpj: string): CnpjEstablishment =>
  normalizeCnpj(cnpj).slice(8, 12) === '0001' ? 'head_office' : 'branch';

/** A raiz do CNPJ (oito primeiras posições): a empresa, sem o estabelecimento. */
export const cnpjCompanyRoot = (cnpj: string): string => normalizeCnpj(cnpj).slice(0, 8);
/** (0.68.0, ADR-0054) Dois estabelecimentos da mesma empresa: a mesma raiz de CNPJ. */
export const isSameCompany = (a: string, b: string): boolean => cnpjCompanyRoot(a) === cnpjCompanyRoot(b);

/**
 * CNPJ de ENTRADA (request): com ou sem máscara, letras minúsculas aceitas; sai normalizado
 * (14 caracteres, maiúsculas). Em respostas use `CnpjValueSchema`.
 */
export const CnpjSchema = z
  .string()
  .max(32, { message: 'CNPJ inválido', abort: true })
  .regex(CNPJ_INPUT_PATTERN, { message: 'CNPJ inválido', abort: true })
  .overwrite(normalizeCnpj)
  .refine(isValidCnpj, 'CNPJ inválido')
  .meta({
    description: 'CNPJ numérico ou alfanumérico, com ou sem máscara',
    example: '11.222.333/0001-81',
  });

/** CNPJ em RESPOSTAS: já normalizado (sem transform). */
export const CnpjValueSchema = z.string().regex(CNPJ_NORMALIZED_PATTERN);

// ---------------------------------------------------------------- UF e fusos

export const UF_CODES = [
  'AC',
  'AL',
  'AP',
  'AM',
  'BA',
  'CE',
  'DF',
  'ES',
  'GO',
  'MA',
  'MT',
  'MS',
  'MG',
  'PA',
  'PB',
  'PR',
  'PE',
  'PI',
  'RJ',
  'RN',
  'RS',
  'RO',
  'RR',
  'SC',
  'SP',
  'SE',
  'TO',
] as const;
export const UfSchema = z.enum(UF_CODES, { error: 'Selecione a UF' });
export type Uf = z.infer<typeof UfSchema>;

/** Fusos horários IANA usados no Brasil. */
export const BR_TIMEZONES = [
  'America/Noronha',
  'America/Belem',
  'America/Fortaleza',
  'America/Recife',
  'America/Araguaina',
  'America/Maceio',
  'America/Bahia',
  'America/Sao_Paulo',
  'America/Campo_Grande',
  'America/Cuiaba',
  'America/Santarem',
  'America/Porto_Velho',
  'America/Boa_Vista',
  'America/Manaus',
  'America/Eirunepe',
  'America/Rio_Branco',
] as const;
export const BrTimezoneSchema = z.enum(BR_TIMEZONES, { error: 'Selecione o fuso horário' });
export type BrTimezone = z.infer<typeof BrTimezoneSchema>;

// ---------------------------------------------------------------- CNES

const CNES_INPUT_PATTERN = /^[\d.\s-]+$/;

/**
 * CNES de ENTRADA — Cadastro Nacional de Estabelecimentos de Saúde: 7 dígitos, com ou sem
 * pontuação/espaços; sai só com os dígitos. Em respostas use `CnesValueSchema`.
 */
export const CnesSchema = z
  .string()
  .max(16, { message: 'CNES deve ter 7 dígitos', abort: true })
  .regex(CNES_INPUT_PATTERN, { message: 'CNES deve ter 7 dígitos', abort: true })
  .overwrite(onlyDigits)
  .refine((v) => /^\d{7}$/.test(v), 'CNES deve ter 7 dígitos')
  .meta({ description: 'CNES (7 dígitos), com ou sem pontuação', example: '1234567' });

/** CNES em RESPOSTAS: 7 dígitos (sem transform). */
export const CnesValueSchema = z.string().regex(/^\d{7}$/);

// ---------------------------------------------------------------- CPF (0.3.0)

/** Caracteres aceitos na ENTRADA do CPF: dígitos e a máscara (`.`, `-`, espaços). */
const CPF_INPUT_PATTERN = /^[\d.\s-]+$/;
export const CPF_PATTERN = /^\d{11}$/;

/** Dígito verificador do CPF (módulo 11) sobre os `n` primeiros dígitos. */
const cpfCheckDigit = (digits: string, n: number): number => {
  let sum = 0;
  for (let i = 0; i < n; i += 1) sum += Number(digits[i]) * (n + 1 - i);
  const rest = (sum * 10) % 11;
  return rest === 10 ? 0 : rest;
};

/**
 * Valida o CPF: 11 dígitos (com ou sem máscara), dígitos verificadores corretos e sem sequência
 * repetida (`111.111.111-11` passa no cálculo, mas não existe).
 */
export function isValidCpf(value: string): boolean {
  if (!CPF_INPUT_PATTERN.test(value)) return false;
  const cpf = onlyDigits(value);
  if (!CPF_PATTERN.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  return cpfCheckDigit(cpf, 9) === Number(cpf[9]) && cpfCheckDigit(cpf, 10) === Number(cpf[10]);
}

/** Formata o CPF como `000.000.000-00`; devolve só os dígitos se estiver incompleto. */
export const formatCpf = (value: string): string =>
  onlyDigits(value).replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');

/**
 * Máscara curta do CPF (M02 2.4.8): só os dígitos verificadores, `•••.•••.•••-34`. A máscara
 * comum `***.456.789-**` revela 6 dos 9 dígitos-base e, com a busca, o número inteiro.
 */
export const maskCpf = (cpf: string): string => `•••.•••.•••-${onlyDigits(cpf).slice(-2)}`;
export const CPF_HINT_PATTERN = /^•••\.•••\.•••-\d{2}$/;

/** CPF de ENTRADA: com ou sem máscara; sai com os 11 dígitos. */
export const CpfSchema = z
  .string()
  .max(20, { message: 'CPF inválido', abort: true })
  .regex(CPF_INPUT_PATTERN, { message: 'CPF inválido', abort: true })
  .overwrite(onlyDigits)
  .refine(isValidCpf, 'CPF inválido')
  .meta({ description: 'CPF, com ou sem máscara', example: '529.982.247-25' });

/** CPF em RESPOSTAS (só em `PatientIdentifiers`, depois de "mostrar completo"): 11 dígitos. */
export const CpfValueSchema = z.string().regex(CPF_PATTERN);

// ---------------------------------------------------------------- CNS (0.3.0)

const CNS_INPUT_PATTERN = /^[\d.\s-]+$/;
export const CNS_PATTERN = /^\d{15}$/;

/**
 * Valida o CNS (Cartão Nacional de Saúde), com a regra oficial do Ministério da Saúde:
 * - 15 dígitos; soma ponderada (pesos 15 a 1) divisível por 11;
 * - definitivo: começa com 1 ou 2, e as posições 12–14 são `000` ou `001` (o número é gerado
 *   a partir do PIS);
 * - provisório: começa com 7, 8 ou 9.
 */
export function isValidCns(value: string): boolean {
  if (!CNS_INPUT_PATTERN.test(value)) return false;
  const cns = onlyDigits(value);
  if (!CNS_PATTERN.test(cns)) return false;
  const first = cns[0];
  if (first === '1' || first === '2') {
    const middle = cns.slice(11, 14);
    if (middle !== '000' && middle !== '001') return false;
  } else if (first !== '7' && first !== '8' && first !== '9') {
    return false;
  }
  let sum = 0;
  for (let i = 0; i < 15; i += 1) sum += Number(cns[i]) * (15 - i);
  return sum % 11 === 0;
}

/** Formata o CNS como `000 0000 0000 0000`. */
export const formatCns = (value: string): string =>
  onlyDigits(value).replace(/^(\d{3})(\d{4})(\d{4})(\d{4})$/, '$1 $2 $3 $4');

/** Máscara curta do CNS: só os 2 últimos dígitos, `••• •••• •••• ••34`. */
export const maskCns = (cns: string): string => `••• •••• •••• ••${onlyDigits(cns).slice(-2)}`;
export const CNS_HINT_PATTERN = /^••• •••• •••• ••\d{2}$/;

/** CNS de ENTRADA: com ou sem espaços; sai com os 15 dígitos. */
export const CnsSchema = z
  .string()
  .max(24, { message: 'CNS inválido', abort: true })
  .regex(CNS_INPUT_PATTERN, { message: 'CNS inválido', abort: true })
  .overwrite(onlyDigits)
  .refine(isValidCns, 'CNS inválido')
  .meta({ description: 'Cartão Nacional de Saúde (15 dígitos), com ou sem espaços', example: '987 6543 2109 8766' });

export const CnsValueSchema = z.string().regex(CNS_PATTERN);

// ---------------------------------------------------------------- Telefone (0.3.0)

/** DDDs em uso no Brasil (Anatel). */
export const BR_AREA_CODES = [
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38, 41, 42, 43, 44, 45, 46, 47, 48,
  49, 51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69, 71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88, 89,
  91, 92, 93, 94, 95, 96, 97, 98, 99,
] as const;
const AREA_CODES = new Set<number>(BR_AREA_CODES);

/** Caracteres aceitos na ENTRADA: dígitos, `+` no início, espaços, parênteses, ponto e hífen. */
const PHONE_INPUT_PATTERN = /^\+?[\d\s().-]+$/;
/** E.164: `+` e de 8 a 15 dígitos, sem zero inicial. */
export const E164_PATTERN = /^\+[1-9]\d{7,14}$/;

/** Número nacional (DDD + número) válido: celular com 9 na frente ou fixo começando de 2 a 5. */
const isValidBrNational = (digits: string): boolean => {
  if (!AREA_CODES.has(Number(digits.slice(0, 2)))) return false;
  if (digits.length === 11) return digits[2] === '9';
  if (digits.length === 10) return /^[2-5]$/.test(digits[2] ?? '');
  return false;
};

/**
 * Normaliza um telefone para E.164 ou devolve `null` se for inválido:
 * - com `+`: número internacional (o `+55` passa pela regra brasileira);
 * - sem `+`: DDD + número (10 dígitos fixo, 11 celular), vira `+55…`.
 */
export function normalizePhone(value: string): string | null {
  const raw = value.trim();
  if (!PHONE_INPUT_PATTERN.test(raw)) return null;
  const digits = onlyDigits(raw);
  if (raw.startsWith('+')) {
    if (digits.startsWith('55')) return isValidBrNational(digits.slice(2)) ? `+${digits}` : null;
    const e164 = `+${digits}`;
    return E164_PATTERN.test(e164) ? e164 : null;
  }
  return isValidBrNational(digits) ? `+55${digits}` : null;
}

/** Formata para exibição: `+55 (82) 98765-4321` vira `(82) 98765-4321`; internacionais ficam em E.164. */
export const formatPhone = (e164: string): string => {
  const match = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(e164);
  return match ? `(${match[1]}) ${match[2]}-${match[3]}` : e164;
};

/** Telefone de ENTRADA: brasileiro com DDD ou internacional com `+`; sai em E.164. */
export const PhoneNumberSchema = z
  .string()
  .max(32, { message: 'Telefone inválido', abort: true })
  .regex(PHONE_INPUT_PATTERN, { message: 'Telefone inválido', abort: true })
  .refine((v) => normalizePhone(v) !== null, { message: 'Telefone inválido: informe o DDD e o número', abort: true })
  .overwrite((v) => normalizePhone(v) ?? v)
  .meta({ description: 'Telefone com DDD, ou internacional com +', example: '(82) 98765-4321' });

export const PhoneNumberValueSchema = z.string().regex(E164_PATTERN);

// ---------------------------------------------------------------- CEP (0.3.0)

const CEP_INPUT_PATTERN = /^[\d.\s-]+$/;

/** CEP de ENTRADA: 8 dígitos, com ou sem hífen; sai só com os dígitos. */
export const CepSchema = z
  .string()
  .max(12, { message: 'CEP deve ter 8 dígitos', abort: true })
  .regex(CEP_INPUT_PATTERN, { message: 'CEP deve ter 8 dígitos', abort: true })
  .overwrite(onlyDigits)
  .refine((v) => /^\d{8}$/.test(v), 'CEP deve ter 8 dígitos')
  .meta({ description: 'CEP (8 dígitos), com ou sem hífen', example: '57000-000' });

export const CepValueSchema = z.string().regex(/^\d{8}$/);

/** Formata o CEP como `00000-000`. */
export const formatCep = (value: string): string => onlyDigits(value).replace(/^(\d{5})(\d{3})$/, '$1-$2');

/** (0.87.0, ADR-0065) Telefone mascarado: `(82) •••••-1234`. O de fora do Brasil mostra só os quatro últimos. */
export const maskPhone = (e164: string): string => {
  const digits = onlyDigits(e164);
  const last = digits.slice(-4);
  return e164.startsWith('+55') ? `(${digits.slice(2, 4)}) •••••-${last}` : `+•••••${last}`;
};

/** (0.87.0, ADR-0065) E-mail mascarado: `m•••@exemplo.com`. */
export const maskEmail = (email: string): string => {
  const at = email.lastIndexOf('@');
  return at < 1 ? '•••' : `${email.slice(0, 1)}•••${email.slice(at)}`;
};
