import { randomInt } from 'node:crypto';

/** Quantidade de códigos de recuperação exibidos no cadastro do MFA. */
export const RECOVERY_CODE_COUNT = 10;

/**
 * Letras maiúsculas e dígitos sem os ambíguos (0/O, 1/I/L): 31 símbolos, 10 posições
 * (≈ 49 bits por código). Formato `XXXXX-XXXXX` (contrato `MfaEnrollConfirmResponse`).
 */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateRecoveryCode(): string {
  let raw = '';
  for (let i = 0; i < 10; i += 1) raw += ALPHABET[randomInt(ALPHABET.length)];
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}

/** 10 códigos distintos, exibidos UMA vez; só o HMAC de cada um vai para o banco. */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const codes = new Set<string>();
  while (codes.size < count) codes.add(generateRecoveryCode());
  return [...codes];
}
