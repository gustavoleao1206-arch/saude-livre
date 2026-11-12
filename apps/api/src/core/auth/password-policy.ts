import { readFileSync } from 'node:fs';

/**
 * Política de senha (M01 2.4.5, NIST 800-63B): 12–128 caracteres (no contrato
 * `NewPasswordSchema`), SEM regras de composição, e recusa de senhas comuns, previsíveis ou
 * ligadas ao próprio usuário, à rede ou ao sistema (`auth.password_too_common`).
 *
 * A lista local (`data/common-passwords.txt`, gerada por `src/scripts/generate-common-passwords.ts`)
 * traz senhas notoriamente comuns, palavras-base pt-BR (inclusive as de senha-padrão: "mudar",
 * "bemvindo", "provisoria"...) e variações. A comparação normaliza a senha (minúsculas, sem
 * acento, sem espaços) e testa também:
 * - o "miolo", sem prefixos/sufixos de dígitos e símbolos e desfazendo a troca de letras por
 *   símbolos — "S3nh@2026!", "123456senha" e "Flamengo@1981" caem na palavra-base da lista;
 * - o miolo só com letras quando há poucos separadores internos — "Senha.Forte.2026",
 *   "Jesus@Cristo123" e "Thiago@Amorim1" viram "senhaforte", "jesuscristo", "thiagoamorim";
 * - senhas só de dígitos: repetição de bloco, progressão ("1234567891011", "102030405060"),
 *   poucos dígitos distintos e sequência comum com até 4 dígitos a mais ("147258369147").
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

const NON_LETTERS = /[^\p{L}]/gu;
const trimNonLetters = (value: string): string => value.replace(/^[^\p{L}]+/u, '').replace(/[^\p{L}]+$/u, '');

/** Até 3 separadores internos e ao menos 6 letras: palavras juntadas, não uma sopa de símbolos. */
const MAX_INNER_SEPARATORS = 3;
const MIN_JOINED_LETTERS = 6;

/** Miolo só com letras ("senha.forte" → "senhaforte"), quando é plausível que sejam palavras. */
function joinedLetters(core: string): string | null {
  const separators = core.match(NON_LETTERS)?.length ?? 0;
  if (separators === 0 || separators > MAX_INNER_SEPARATORS) return null;
  const letters = core.replace(NON_LETTERS, '');
  return letters.length >= MIN_JOINED_LETTERS ? letters : null;
}

/** Formas comparadas com a lista: inteira, miolo de letras, miolo sem troca de símbolos e juntado. */
function candidateForms(normalized: string): Set<string> {
  const forms = new Set<string>([normalized, unleet(normalized)]);
  // Miolo sem prefixo/sufixo de dígitos e símbolos ("123senha!2026" → "senha").
  const core = trimNonLetters(normalized);
  forms.add(core);
  // Miolo sem dígitos nas pontas, depois sem a troca de símbolos ("s3nh@2026" → "senha").
  const withoutDigits = normalized.replace(/^\d+/, '').replace(/\d+$/, '');
  const unleeted = unleet(withoutDigits);
  forms.add(unleeted);
  const unleetedCore = trimNonLetters(unleeted);
  forms.add(unleetedCore);
  // Palavras separadas por símbolos ("senha@forte", "s3nh@.f0rt3" → "senhaforte").
  for (const candidate of [core, unleetedCore]) {
    const joined = joinedLetters(candidate);
    if (joined) forms.add(joined);
  }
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

/** Repetição de um bloco, com o último incompleto ("123412341234", "abcabcabcab"). */
function isPeriodic(value: string): boolean {
  for (let size = 1; size <= value.length / 2; size += 1) {
    let periodic = true;
    for (let i = size; i < value.length && periodic; i += 1) periodic = value[i] === value[i - size];
    if (periodic) return true;
  }
  return false;
}

/** Números em progressão aritmética escritos em sequência ("1234567891011", "102030405060"). */
function isCountingSequence(digits: string): boolean {
  for (let first = 1; first <= 3; first += 1) {
    for (let second = 1; second <= 3 && first + second <= digits.length; second += 1) {
      const a = Number(digits.slice(0, first));
      const step = Number(digits.slice(first, first + second)) - a;
      if (step === 0) continue;
      let built = '';
      for (let n = a; n >= 0 && built.length < digits.length; n += step) built += String(n);
      if (built.startsWith(digits)) return true;
    }
  }
  return false;
}

const MIN_DISTINCT_DIGITS = 5;
const MAX_DIGIT_AFFIX = 4;
const MIN_DIGIT_CORE = 6;

/** Senha só de dígitos previsível (o miolo de letras não existe para comparar com a lista). */
function isPredictableDigits(digits: string, list: ReadonlySet<string>): boolean {
  if (new Set(digits).size < MIN_DISTINCT_DIGITS || isCountingSequence(digits)) return true;
  // Sequência comum com poucos dígitos a mais ("123456789" + "987", "147258369" + "147").
  for (let cut = 1; cut <= MAX_DIGIT_AFFIX && digits.length - cut >= MIN_DIGIT_CORE; cut += 1) {
    for (const core of [digits.slice(0, -cut), digits.slice(cut)]) {
      if (list.has(core) || isSequential(core)) return true;
    }
  }
  return false;
}

/** Nome do sistema: as senhas não podem ser derivadas dele. */
const SYSTEM_NAME = 'Saúde Livre';

/**
 * Palavras do usuário, da rede e do sistema, sem acento (4+ letras): cada palavra, os pares em
 * qualquer ordem ("thiagoamorim", "amorimleao") e os trechos consecutivos com as partículas
 * ("luisthiagoleao", "mariadasilva").
 */
function contextWords(context: PasswordContext): Set<string> {
  const words = new Set<string>();
  const addAll = (value: string | null | undefined, separator: RegExp): void => {
    if (!value) return;
    const tokens = value
      .split(separator)
      .map((part) => normalizePasswordText(part))
      .filter((part) => part !== '');
    const significant = tokens.filter((part) => part.length >= 4);
    for (const token of significant) words.add(token);
    for (const a of significant) for (const b of significant) if (a !== b) words.add(a + b);
    for (let i = 0; i < tokens.length; i += 1) {
      for (let j = i + 2; j <= tokens.length; j += 1) words.add(tokens.slice(i, j).join(''));
    }
    words.add(significant.join(''));
  };
  addAll(context.name, /\s+/);
  addAll(context.email?.split('@')[0], /[._+-]+/);
  addAll(context.tenantName, /\s+/);
  addAll(SYSTEM_NAME, /\s+/);
  for (const word of words) if (word.length < 4) words.delete(word);
  return words;
}

export interface PasswordContext {
  readonly name?: string | null;
  readonly email?: string | null;
  /** Nome da rede (tenant). */
  readonly tenantName?: string | null;
}

/**
 * `true` se a senha for comum ou previsível: está na lista (direto ou pelo miolo), é sequência
 * ou repetição, é só de dígitos previsíveis, ou é só o nome/e-mail do usuário, o nome da rede ou
 * do sistema com enfeites ("mariasouza2026", "Thiago@Amorim1").
 */
export function isCommonPassword(password: string, context: PasswordContext = {}): boolean {
  const normalized = normalizePasswordText(password);
  if (normalized === '' || isSequential(normalized) || isPeriodic(normalized)) return true;
  const list = loadList();
  if (/^\d+$/.test(normalized) && isPredictableDigits(normalized, list)) return true;
  const forms = candidateForms(normalized);
  for (const form of forms) if (list.has(form)) return true;
  const personal = contextWords(context);
  for (const form of forms) if (personal.has(form)) return true;
  return false;
}
