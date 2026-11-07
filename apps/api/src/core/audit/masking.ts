/** Valor que substitui dados sensíveis na auditoria. */
export const MASK = '[oculto]';

/**
 * Chaves cujo valor NUNCA vai para `audit_events.changes` (senha, token, segredo TOTP, código
 * de MFA ou de recuperação, hash, cookie). A comparação ignora maiúsculas. `code` sozinho é
 * tratado como código de verificação; códigos de cadastro têm nome próprio (ex.: `unitCode`).
 */
const SENSITIVE_KEY =
  /pass(word)?|senha|token|secret|segredo|hash|recovery|otp|cookie|cpf|pepper|ciphertext|^code$|^codigo$|mfa_?code/i;

const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;
const MAX_STRING = 200;
const MAX_DEPTH = 4;
const MAX_ITEMS = 50;

/** E-mail mascarado para exibição (`a***@exemplo.test`). */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) return MASK;
  return `${email[0]}***@${email.slice(at + 1)}`;
}

function maskValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') {
    if (EMAIL_RE.test(value)) return maskEmail(value);
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  }
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return MASK;
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((item) => maskValue(item, depth + 1));
  if (typeof value === 'object') return maskObject(value as Record<string, unknown>, depth + 1);
  return MASK;
}

function maskObject(input: Record<string, unknown>, depth: number): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input).slice(0, MAX_ITEMS)) {
    output[key] = SENSITIVE_KEY.test(key) ? MASK : maskValue(value, depth);
  }
  return output;
}

/**
 * `changes` da auditoria já mascarado: chaves sensíveis viram `[oculto]`, e-mails são
 * parcialmente ocultados, textos longos são cortados e a profundidade é limitada.
 */
export function maskChanges(changes: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!changes) return null;
  return maskObject(changes, 0);
}

/** Texto curto para colunas de exibição (rótulo do alvo, nome da unidade). */
export function clip(value: string | null | undefined, max: number): string | null {
  if (value === null || value === undefined) return null;
  return value.length > max ? value.slice(0, max) : value;
}
