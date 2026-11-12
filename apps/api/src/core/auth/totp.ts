import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * TOTP (RFC 6238) sobre HOTP (RFC 4226) com `node:crypto`: HMAC-SHA-1, 6 dígitos, passo de
 * 30 s — o padrão que todos os aplicativos autenticadores entendem. Testado contra os vetores
 * oficiais das duas RFCs (totp.test.ts).
 */
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Tolerância de relógio: aceita o passo anterior e o seguinte (±30 s). */
export const TOTP_WINDOW = 1;
/** 160 bits (tamanho recomendado pela RFC 4226 para HMAC-SHA-1). */
export const TOTP_SECRET_BYTES = 20;

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Base32 (RFC 4648) sem preenchimento, como os apps autenticadores esperam. */
export function base32Encode(data: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(text: string): Buffer {
  const clean = text.replace(/=+$/, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const output: number[] = [];
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) throw new Error('Base32 inválido');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

export function generateTotpSecret(): Buffer {
  return randomBytes(TOTP_SECRET_BYTES);
}

/** HOTP (RFC 4226, seção 5.3) com HMAC-SHA-1 e truncamento dinâmico. */
export function hotp(secret: Uint8Array, counter: bigint, digits = TOTP_DIGITS): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(counter);
  const mac = createHmac('sha1', secret).update(message).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary = ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** Passo de tempo (contador T da RFC 6238) de um instante. */
export function totpStep(at: Date, period = TOTP_PERIOD_SECONDS): bigint {
  return BigInt(Math.floor(at.getTime() / 1000 / period));
}

export function totp(secret: Uint8Array, at: Date, digits = TOTP_DIGITS, period = TOTP_PERIOD_SECONDS): string {
  return hotp(secret, totpStep(at, period), digits);
}

const sameCode = (a: string, b: string): boolean =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Confere o código na janela ±`TOTP_WINDOW` e devolve o passo aceito, ou `null`.
 * Anti-replay: passos menores ou iguais a `lastUsedStep` (último código aceito) são recusados —
 * o mesmo código não vale duas vezes, nem um código mais antigo que o último usado.
 */
export function verifyTotp(
  secret: Uint8Array,
  code: string,
  at: Date,
  options: { lastUsedStep?: bigint | null; window?: number } = {},
): bigint | null {
  if (!/^\d{6}$/.test(code)) return null;
  const current = totpStep(at);
  const window = options.window ?? TOTP_WINDOW;
  let matched: bigint | null = null;
  // Percorre a janela inteira (sem sair cedo) para o tempo não depender de qual passo confere.
  for (let delta = -window; delta <= window; delta += 1) {
    const step = current + BigInt(delta);
    if (step < 0n) continue;
    if (sameCode(hotp(secret, step), code) && matched === null) matched = step;
  }
  if (matched === null) return null;
  if (options.lastUsedStep !== undefined && options.lastUsedStep !== null && matched <= options.lastUsedStep) {
    return null;
  }
  return matched;
}

/** URI `otpauth://` para o QR do aplicativo autenticador (formato do Google Authenticator). */
export function otpauthUri(params: { secret: Uint8Array; issuer: string; account: string }): string {
  const label = `${encodeURIComponent(params.issuer)}:${encodeURIComponent(params.account)}`;
  const query = new URLSearchParams({
    secret: base32Encode(params.secret),
    issuer: params.issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString().replace(/\+/g, '%20')}`;
}
