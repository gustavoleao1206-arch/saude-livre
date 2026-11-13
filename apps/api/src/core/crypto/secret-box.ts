import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';

/** Bytes no formato que o Prisma aceita em colunas `bytea` (cópia própria, sem buffer compartilhado). */
export type Bytes = Uint8Array<ArrayBuffer>;
export const toBytes = (data: Uint8Array): Bytes => new Uint8Array(data);

/** Versão da chave gravada no primeiro byte do texto cifrado (chaveiro: só a v1 por ora). */
const KEY_VERSION = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export class SecretBoxError extends Error {
  override readonly name = 'SecretBoxError';
}

/**
 * Subchave de 32 bytes derivada da `DATA_ENCRYPTION_KEY` por HKDF-SHA256, uma por finalidade
 * (separação de domínio): o texto cifrado de uma finalidade não abre com a chave de outra.
 */
export const deriveSubkey = (masterBase64: string, info: string): Buffer =>
  Buffer.from(hkdfSync('sha256', Buffer.from(masterBase64, 'base64'), Buffer.alloc(0), info, 32));

/**
 * AES-256-GCM. Formato: `versão(1) | nonce(12) | tag(16) | cifrado`. O `aad` (dados associados)
 * prende o texto cifrado ao registro: copiado para outra linha ou outro campo, não decifra.
 * Rotação futura: nova versão no chaveiro, decifrando as antigas pela versão gravada.
 */
export class AeadBox {
  private readonly keys: ReadonlyMap<number, Buffer>;

  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('A chave AES-256-GCM precisa de 32 bytes');
    this.keys = new Map([[KEY_VERSION, key]]);
  }

  seal(plaintext: Uint8Array, aad: string): Bytes {
    const key = this.keys.get(KEY_VERSION)!;
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(aad));
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return toBytes(Buffer.concat([Buffer.from([KEY_VERSION]), nonce, cipher.getAuthTag(), encrypted]));
  }

  open(sealed: Uint8Array, aad: string): Buffer {
    const blob = Buffer.from(sealed);
    const key = this.keys.get(blob[0] ?? -1);
    if (!key || blob.length <= 1 + NONCE_BYTES + TAG_BYTES) throw new SecretBoxError('Segredo cifrado inválido');
    const nonce = blob.subarray(1, 1 + NONCE_BYTES);
    const tag = blob.subarray(1 + NONCE_BYTES, 1 + NONCE_BYTES + TAG_BYTES);
    const encrypted = blob.subarray(1 + NONCE_BYTES + TAG_BYTES);
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, nonce);
      decipher.setAAD(Buffer.from(aad));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(encrypted), decipher.final()]);
    } catch {
      throw new SecretBoxError('Segredo cifrado inválido');
    }
  }
}

/**
 * Segredos de autenticação guardados no banco (segredo TOTP), com a `DATA_ENCRYPTION_KEY` direta
 * (versão 1 do chaveiro, desde o M01; mudar a chave aqui tornaria ilegíveis os segredos gravados).
 */
@Injectable()
export class SecretBox extends AeadBox {
  constructor(@Inject(APP_ENV) env: Pick<Env, 'DATA_ENCRYPTION_KEY'>) {
    super(Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64'));
  }
}
