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
