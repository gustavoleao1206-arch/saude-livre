// TOTP (RFC 6238, sobre HOTP da RFC 4226) com node:crypto: HMAC-SHA-1, 6 dígitos, passo de 30 s —
// o mesmo que um aplicativo autenticador calcula a partir do segredo exibido no cadastro do MFA.
import { createHmac } from "node:crypto";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of text.replace(/[\s=]/g, "").toUpperCase()) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error("Segredo TOTP em base32 inválido");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function hotp(secret: Buffer, counter: bigint, digits = 6): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(counter);
  const mac = createHmac("sha1", secret).update(message).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary = ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/** Passo de 30 s do instante informado (o contador do TOTP). */
export function totpStep(at = Date.now(), period = 30): number {
  return Math.floor(at / 1000 / period);
}

/** Código TOTP do segredo (base32) num passo. */
export function totpAtStep(secretBase32: string, step: number): string {
  return hotp(base32Decode(secretBase32), BigInt(step));
}

/** Código TOTP do segredo (base32) no instante informado. */
export function totp(secretBase32: string, at = Date.now(), period = 30): string {
  return totpAtStep(secretBase32, totpStep(at, period));
}

/** Segundos até o próximo passo de 30 s (para não enviar um código prestes a vencer). */
export function secondsLeftInStep(at = Date.now(), period = 30): number {
  return period - (Math.floor(at / 1000) % period);
}
