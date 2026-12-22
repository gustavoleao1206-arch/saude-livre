import { createCipheriv, createDecipheriv, createHash } from 'node:crypto';

/**
 * PDF protegido que ABRE SEM SENHA (ADR-0064): bancos e emissores costumam travar só a edição e a cópia, com a senha de
 * abertura vazia, e todo leitor de PDF abre o arquivo. Aqui se deriva a chave com a senha vazia (o "standard security
 * handler" da ISO 32000: RC4 de 40 a 128 bits, AES-128 e AES-256). Quando a senha vazia não confere, o arquivo pede
 * senha de verdade e continua recusado (`null`): nada tenta adivinhar a senha.
 */

const PASSWORD_PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');

export type StreamDecryptor = (data: Buffer, objectNumber: number, generation: number) => Buffer | null;

const md5 = (...parts: readonly Uint8Array[]): Buffer => {
  const hash = createHash('md5');
  for (const part of parts) hash.update(part);
  return hash.digest();
};

/** RC4 (o OpenSSL 3 do Node não o traz): só para decifrar o que o leitor de PDF de qualquer computador decifra. */
export function rc4(key: Uint8Array, data: Uint8Array): Buffer {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i]! + key[i % key.length]!) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
  }
  const out = Buffer.alloc(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + s[i]!) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
    out[k] = data[k]! ^ s[(s[i]! + s[j]!) & 255]!;
  }
  return out;
}

function aesCbc(key: Buffer, data: Buffer): Buffer | null {
  const length = 16 + Math.floor((data.length - 16) / 16) * 16;
  if (data.length < 32) return null;
  const decipher = createDecipheriv(key.length === 32 ? 'aes-256-cbc' : 'aes-128-cbc', key, data.subarray(0, 16));
  decipher.setAutoPadding(false);
  const out = Buffer.concat([decipher.update(data.subarray(16, length)), decipher.final()]);
  const pad = out.at(-1) ?? 0;
  return pad >= 1 && pad <= 16 ? out.subarray(0, out.length - pad) : out;
}

/** O resumo da revisão 6 (ISO 32000-2, algoritmo 2.B) para a senha vazia; na revisão 5, um SHA-256 só. */
function hashV5(salt: Buffer, revision: number): Buffer {
  let k = createHash('sha256').update(salt).digest();
  if (revision < 6) return k;
  for (let round = 0, last = 0; round < 64 || last > round - 32; round++) {
    const block = Buffer.concat(Array.from({ length: 64 }, () => k));
    // A chave e o vetor saem do próprio resumo, como manda o algoritmo 2.B.
    const cipher = encryptBlocks(k.subarray(0, 16), k.subarray(16, 32), block);
    const size = cipher.subarray(0, 16).reduce((sum, byte) => sum + byte, 0) % 3;
    k = createHash(['sha256', 'sha384', 'sha512'][size]!).update(cipher).digest();
    last = cipher.at(-1)!;
  }
  return k.subarray(0, 32);
}

function encryptBlocks(key: Buffer, iv: Buffer, data: Buffer): Buffer {
  const cipher = createCipheriv('aes-128-cbc', key, iv);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

export interface EncryptionInput {
  /** O dicionário `/Encrypt`, sem as strings interpretadas. */
  readonly dict: string;
  /** Uma string do dicionário (`/O`, `/U`, `/UE`), já em bytes. */
  readonly bytesOf: (key: string) => Buffer | null;
  /** O primeiro `/ID` do trailer. */
  readonly id: Buffer;
}

const numberOf = (dict: string, key: string): number | null => {
  const m = new RegExp(`/${key}\\s+(-?\\d+)`).exec(dict);
  return m ? Number(m[1]) : null;
};

/** A função que decifra os streams com a senha vazia; nulo quando o arquivo pede senha ou usa outra proteção. */
export function emptyPasswordDecryptor(input: EncryptionInput): StreamDecryptor | null {
  const { dict } = input;
  if (!/\/Filter\s*\/Standard\b/.test(dict)) return null;
  const version = numberOf(dict, 'V') ?? 0;
  const revision = numberOf(dict, 'R') ?? 0;
  const owner = input.bytesOf('O');
  const user = input.bytesOf('U');
  if (!owner || !user) return null;
  const method = /\/CFM\s*\/(\w+)/.exec(dict)?.[1] ?? (version >= 4 ? 'None' : 'V2');
  const aes = method === 'AESV2' || method === 'AESV3';

  if (version >= 5) {
    const wrapped = input.bytesOf('UE');
    if (!wrapped || wrapped.length < 32 || user.length < 48) return null;
    if (!hashV5(user.subarray(32, 40), revision).equals(user.subarray(0, 32))) return null;
    const unwrap = createDecipheriv('aes-256-cbc', hashV5(user.subarray(40, 48), revision), Buffer.alloc(16));
    unwrap.setAutoPadding(false);
    const key = Buffer.concat([unwrap.update(wrapped.subarray(0, 32)), unwrap.final()]);
    return (data) => aesCbc(key, data);
  }

  if (![1, 2, 4].includes(version) || owner.length < 32) return null;
  const size =
    version === 1 ? 5 : Math.min(16, Math.max(5, (numberOf(dict, 'Length') ?? (version === 4 ? 128 : 40)) / 8));
  const permissions = Buffer.alloc(4);
  permissions.writeInt32LE((numberOf(dict, 'P') ?? 0) | 0);
  const plainMetadata = revision >= 4 && /\/EncryptMetadata\s+false/.test(dict);
  let key = md5(PASSWORD_PAD, owner.subarray(0, 32), permissions, input.id, Buffer.alloc(plainMetadata ? 4 : 0, 0xff));
  if (revision >= 3) for (let i = 0; i < 50; i++) key = md5(key.subarray(0, size));
  key = key.subarray(0, size);

  // A senha vazia confere? Senão, o arquivo pede senha para abrir.
  if (revision >= 3) {
    let check = rc4(key, md5(PASSWORD_PAD, input.id));
    for (let i = 1; i <= 19; i++)
      check = rc4(
        key.map((b) => b ^ i),
        check,
      );
    if (!check.equals(user.subarray(0, 16))) return null;
  } else if (!rc4(key, PASSWORD_PAD).equals(user.subarray(0, 32))) return null;

  if (method === 'None') return (data) => data;
  return (data, objectNumber, generation) => {
    const suffix = Buffer.from([
      objectNumber & 255,
      (objectNumber >> 8) & 255,
      (objectNumber >> 16) & 255,
      generation & 255,
      (generation >> 8) & 255,
    ]);
    const objectKey = md5(key, suffix, aes ? Buffer.from('sAlT', 'latin1') : Buffer.alloc(0)).subarray(
      0,
      Math.min(16, key.length + 5),
    );
    return aes ? aesCbc(objectKey, data) : rc4(objectKey, data);
  };
}
