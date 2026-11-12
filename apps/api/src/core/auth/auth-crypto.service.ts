import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';

/**
 * Finalidades dos HMACs: separação de domínio (um hash de sessão nunca vale como outro).
 * `login_email` / `login_origin` = chaves dos contadores de falhas de login por e-mail e por
 * e-mail × origem (nunca o e-mail em claro).
 */
export type TokenPurpose = 'session' | 'trusted_device' | 'recovery_code' | 'login_email' | 'login_origin';

/** Bytes no formato que o Prisma aceita em colunas `bytea` (cópia própria, sem buffer compartilhado). */
export type Bytes = Uint8Array<ArrayBuffer>;
const toBytes = (data: Uint8Array): Bytes => new Uint8Array(data);

/** Token aleatório de 32 bytes (256 bits) em base64url: 43 caracteres. */
const TOKEN_BYTES = 32;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export interface IssuedToken {
  /** Vai SÓ para o cookie (nunca para banco, log ou corpo de resposta). */
  readonly token: string;
  /** HMAC-SHA256(SESSION_PEPPER) — o que o banco guarda (32 bytes). */
  readonly hash: Bytes;
}

/**
 * Tokens opacos (sessão, dispositivo confiável) e códigos de recuperação: o banco guarda só
 * HMAC-SHA256 com `SESSION_PEPPER` (segredo fora do banco). Um vazamento do banco não permite
 * usar nem reconstruir os tokens.
 */
@Injectable()
export class TokenHasher {
  private readonly pepper: Buffer;

  constructor(@Inject(APP_ENV) env: Env) {
    this.pepper = Buffer.from(env.SESSION_PEPPER, 'base64');
  }

  issue(purpose: Exclude<TokenPurpose, 'recovery_code' | 'login_email' | 'login_origin'>): IssuedToken {
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    return { token, hash: this.hash(purpose, token) };
  }

  hash(purpose: TokenPurpose, value: string): Bytes {
    return toBytes(createHmac('sha256', this.pepper).update(`${purpose}:${value}`).digest());
  }

  /** Formato de token emitido por `issue()`; qualquer outro valor de cookie é ignorado. */
  static isWellFormed(value: unknown): value is string {
    return typeof value === 'string' && TOKEN_RE.test(value);
  }
}

/** Versão da chave gravada no primeiro byte do texto cifrado (chaveiro: só a v1 por ora). */
const KEY_VERSION = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export class SecretBoxError extends Error {
  override readonly name = 'SecretBoxError';
}

/**
 * AES-256-GCM com `DATA_ENCRYPTION_KEY` para segredos guardados no banco (segredo TOTP).
 * Formato: `versão(1) | nonce(12) | tag(16) | cifrado`. O `aad` (dados associados) prende o
 * texto cifrado ao registro (ex.: tenant + usuário): copiado para outra linha, não decifra.
 * Rotação futura: nova versão no chaveiro, decifrando as antigas pela versão gravada.
 */
@Injectable()
export class SecretBox {
  private readonly keys: ReadonlyMap<number, Buffer>;

  constructor(@Inject(APP_ENV) env: Env) {
    this.keys = new Map([[KEY_VERSION, Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64')]]);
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
