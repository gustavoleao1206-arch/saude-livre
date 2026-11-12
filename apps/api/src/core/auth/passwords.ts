import { randomInt } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { TEMPORARY_PASSWORD_TTL_HOURS } from '@sl/contracts';

/**
 * argon2id (padrão do @node-rs/argon2) com os parâmetros mínimos recomendados pela OWASP:
 * 19 MiB de memória, 2 passagens, 1 via. O resultado é uma string PHC (`$argon2id$v=19$...`).
 */
const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

/** Compara em tempo constante; hash malformado conta como senha errada. */
export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

const charRange = (first: string, last: string): string[] =>
  Array.from({ length: last.charCodeAt(0) - first.charCodeAt(0) + 1 }, (_, i) =>
    String.fromCharCode(first.charCodeAt(0) + i),
  );

/**
 * Letras e dígitos SEM os ambíguos (0/O/o, 1/I/l) para facilitar a entrega pessoal da senha:
 * 56 caracteres.
 */
const TEMPORARY_PASSWORD_ALPHABET = [...charRange('A', 'Z'), ...charRange('a', 'z'), ...charRange('2', '9')]
  .filter((c) => !'IOlo'.includes(c))
  .join('');
const GROUPS = 4;
const GROUP_SIZE = 5;

/**
 * Senha provisória gerada pelo sistema: 4 grupos de 5 caracteres (≈ 115 bits de entropia),
 * ex.: `Xk7mP-q9Rt2-Hn4sW-b8ZcE`. Exibida uma única vez a quem executou a ação; nunca vai
 * para log, banco (só o hash) ou tabela de idempotência.
 */
export function generateTemporaryPassword(): string {
  const groups: string[] = [];
  for (let g = 0; g < GROUPS; g += 1) {
    let group = '';
    for (let i = 0; i < GROUP_SIZE; i += 1) {
      group += TEMPORARY_PASSWORD_ALPHABET[randomInt(TEMPORARY_PASSWORD_ALPHABET.length)];
    }
    groups.push(group);
  }
  return groups.join('-');
}

/** Validade da senha provisória (72 h, `TEMPORARY_PASSWORD_TTL_HOURS`). */
export function temporaryPasswordExpiresAt(now: Date = new Date()): Date {
  return new Date(now.getTime() + TEMPORARY_PASSWORD_TTL_HOURS * 3_600_000);
}
