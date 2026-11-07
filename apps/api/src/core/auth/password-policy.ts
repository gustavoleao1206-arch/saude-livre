import { readFileSync } from 'node:fs';

/**
 * Política de senha (M01 2.4.5, NIST 800-63B): 12–128 caracteres (no contrato
 * `NewPasswordSchema`), SEM regras de composição, e recusa de senhas comuns, previsíveis ou
 * ligadas ao próprio usuário (`auth.password_too_common`).
 *
 * A lista local (`data/common-passwords.txt`, gerada por `src/scripts/generate-common-passwords.ts`)
 * traz senhas notoriamente comuns, palavras-base pt-BR e variações. A comparação normaliza a senha
 * (minúsculas, sem acento, sem espaços) e testa também o "miolo": sem prefixos/sufixos de
 * dígitos e símbolos e desfazendo a troca de letras por símbolos — "S3nh@2026!", "123456senha"
 * e "Flamengo@1981" caem na palavra-base da lista.
 */
const LIST_URL = new URL('./data/common-passwords.txt', import.meta.url);

let commonPasswords: ReadonlySet<string> | undefined;

function loadList(): ReadonlySet<string> {
  commonPasswords ??= new Set(
    readFileSync(LIST_URL, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#')),
  );
  return commonPasswords;
}

/** Quantidade de entradas da lista (diagnóstico e testes). */
export function commonPasswordCount(): number {
  return loadList().size;
}

/** Minúsculas, sem acento (NFD sem marcas) e sem espaços. */
export function normalizePasswordText(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, '');
}

const LEET: Readonly<Record<string, string>> = {
  '@': 'a',
  '4': 'a',
  '3': 'e',
  '1': 'i',
  '0': 'o',
  $: 's',
  '5': 's',
  '7': 't',
};
const unleet = (value: string): string => value.replace(/[@4310$57]/g, (c) => LEET[c] ?? c);

/** Formas comparadas com a lista: inteira, miolo de letras e miolo sem troca de símbolos. */
function candidateForms(normalized: string): Set<string> {
  const forms = new Set<string>([normalized, unleet(normalized)]);
  // Miolo sem prefixo/sufixo de dígitos e símbolos ("123senha!2026" → "senha").
  forms.add(normalized.replace(/^[^\p{L}]+/u, '').replace(/[^\p{L}]+$/u, ''));
  // Miolo sem dígitos nas pontas, depois sem a troca de símbolos ("s3nh@2026" → "senha").
  const withoutDigits = normalized.replace(/^\d+/, '').replace(/\d+$/, '');
  const unleeted = unleet(withoutDigits);
  forms.add(unleeted);
  forms.add(unleeted.replace(/^[^\p{L}]+/u, '').replace(/[^\p{L}]+$/u, ''));
  // Palavra repetida ("senhasenha2026" → "senha").
  for (const form of [...forms]) {
    if (form.length >= 6 && form.length % 2 === 0 && form.slice(0, form.length / 2) === form.slice(form.length / 2)) {
      forms.add(form.slice(0, form.length / 2));
    }
  }
  forms.delete('');
  return forms;
}

const SEQUENCES = [
  '01234567890123456789',
  'abcdefghijklmnopqrstuvwxyz',
  'qwertyuiopasdfghjklzxcvbnm',
  'qwertyuiop',
  'asdfghjkl',
  'zxcvbnm',
  '1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9ol0p',
  'zaq1xsw2cde3vfr4bgt5nhy6mju7',
];

/** Sequência ou repetição simples ("123456789012", "abcdefghijkl", "qwertyuiopas", "zyxwvu..."). */
function isSequential(normalized: string): boolean {
  if (new Set(normalized).size < 4) return true;
  return SEQUENCES.some((sequence) => {
    for (const s of [sequence, [...sequence].reverse().join('')]) {
      const repeated = s.repeat(Math.ceil(normalized.length / s.length) + 1);
      if (repeated.includes(normalized)) return true;
    }
    return false;
  });
}

/** Palavras do próprio usuário (nome e e-mail) com 4+ letras, sem acento, e a junção delas. */
function contextWords(context: PasswordContext): Set<string> {
  const words = new Set<string>();
  const addAll = (value: string | null | undefined, separator: RegExp): void => {
    if (!value) return;
    const tokens = value
      .split(separator)
      .map((part) => normalizePasswordText(part))
      .filter((part) => part.length >= 4);
    for (const token of tokens) words.add(token);
    const joined = tokens.join('');
    if (joined.length >= 4) words.add(joined);
  };
  addAll(context.name, /\s+/);
  addAll(context.email?.split('@')[0], /[._+-]+/);
  return words;
}

export interface PasswordContext {
  readonly name?: string | null;
  readonly email?: string | null;
}

/**
 * `true` se a senha for comum ou previsível: está na lista (direto ou pelo miolo), é sequência
 * ou repetição, ou é só o nome/e-mail do usuário com enfeites ("mariasouza2026").
 */
export function isCommonPassword(password: string, context: PasswordContext = {}): boolean {
  const normalized = normalizePasswordText(password);
  if (normalized === '' || isSequential(normalized)) return true;
  const list = loadList();
  const forms = candidateForms(normalized);
  for (const form of forms) if (list.has(form)) return true;
  const personal = contextWords(context);
  for (const form of forms) if (personal.has(form)) return true;
  return false;
}
