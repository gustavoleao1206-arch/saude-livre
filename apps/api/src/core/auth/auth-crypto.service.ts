import { createHmac, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { type Bytes, toBytes } from '../crypto/secret-box.js';

export type { Bytes } from '../crypto/secret-box.js';

/**
 * Finalidades dos HMACs: separação de domínio (um hash de sessão nunca vale como outro).
 * `login_email` / `login_origin` = chaves dos contadores de falhas de login por e-mail e por
 * e-mail × origem (nunca o e-mail em claro).
 */
export type TokenPurpose =
  | 'session'
  /** (M07) O link de assinatura .ics da agenda. */
  | 'calendar_feed'
  | 'trusted_device'
  | 'recovery_code'
  | 'login_email'
  | 'login_origin'
  /** (M02) Corpo da requisição na tabela de idempotência: nada derivado do corpo sem chave. */
  | 'idempotency_request'
  /** (ADR-0035) O link da redefinição de senha por e-mail. */
  | 'password_reset';

/** Token aleatório de 32 bytes (256 bits) em base64url: 43 caracteres. */
const TOKEN_BYTES = 32;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export interface IssuedToken {
  /** Vai SÓ para o cookie ou o link do e-mail (nunca para banco, log ou corpo de resposta). */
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

  issue(purpose: 'session' | 'trusted_device' | 'calendar_feed' | 'password_reset'): IssuedToken {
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
