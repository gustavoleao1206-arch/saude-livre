import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { AeadBox, deriveSubkey } from '../crypto/secret-box.js';
import type { LoginOrigin } from './login-attempt-store.service.js';

/**
 * Escolha da rede no login (M15b, ADR-0028). Quando a senha confere em mais de uma conta com o mesmo e-mail, a API não
 * abre sessão: devolve os nomes dessas redes e grava um cookie `HttpOnly` de 2 minutos com a escolha cifrada e
 * autenticada (AES-256-GCM, subchave própria da `DATA_ENCRYPTION_KEY`). Só as contas cuja senha conferiu entram nele,
 * e nada fica gravado no servidor (nenhuma tabela liga as contas de redes diferentes).
 *
 * A escolha vale só para esse login: expira em 2 minutos, o cookie some ao escolher, e a rede escolhida precisa estar
 * na lista. Quem não tem o cookie (outro navegador) não escolhe nada.
 */

export const LOGIN_CHOICE_TTL_MS = 2 * 60 * 1000;
const HKDF_INFO = 'sl:login-choice:v1';
const AAD = 'login-choice:v1';
/** Tamanho máximo do cookie aceito na leitura (5 contas cabem com folga). */
export const LOGIN_CHOICE_MAX_LENGTH = 2048;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface LoginChoiceCandidate {
  readonly tenantId: string;
  readonly userId: string;
}

export interface LoginChoice {
  /** E-mail digitado (para zerar os contadores do login ao entrar). */
  readonly email: string;
  /** Origem da tentativa que conferiu a senha (IP ou dispositivo confiável). */
  readonly origin: LoginOrigin;
  readonly candidates: readonly LoginChoiceCandidate[];
  readonly expiresAt: Date;
}

interface Payload {
  v: 1;
  exp: number;
  e: string;
  o: { k: 'ip' | 'device'; key: string; d?: string };
  c: [string, string][];
}

@Injectable()
export class LoginChoiceSealer {
  private readonly box: AeadBox;

  constructor(@Inject(APP_ENV) env: Pick<Env, 'DATA_ENCRYPTION_KEY'>) {
    this.box = new AeadBox(deriveSubkey(env.DATA_ENCRYPTION_KEY, HKDF_INFO));
  }

  seal(choice: LoginChoice): string {
    const payload: Payload = {
      v: 1,
      exp: choice.expiresAt.getTime(),
      e: choice.email,
      o:
        choice.origin.kind === 'device'
          ? { k: 'device', key: choice.origin.key, d: choice.origin.deviceId }
          : { k: 'ip', key: choice.origin.key },
      c: choice.candidates.map((c) => [c.tenantId, c.userId]),
    };
    return Buffer.from(this.box.seal(Buffer.from(JSON.stringify(payload), 'utf8'), AAD)).toString('base64url');
  }

  /** A escolha do cookie, se for autêntica e ainda válida; senão nulo (adulterada, vencida ou de outro formato). */
  open(sealed: string | null, now: Date): LoginChoice | null {
    if (!sealed || sealed.length > LOGIN_CHOICE_MAX_LENGTH || !/^[A-Za-z0-9_-]+$/.test(sealed)) return null;
    let payload: Payload;
    try {
      payload = JSON.parse(this.box.open(Buffer.from(sealed, 'base64url'), AAD).toString('utf8')) as Payload;
    } catch {
      return null;
    }
    if (payload.v !== 1 || typeof payload.exp !== 'number' || payload.exp <= now.getTime()) return null;
    if (!Array.isArray(payload.c) || payload.c.length < 2 || payload.c.length > 5) return null;
    if (
      !payload.c.every((pair) => Array.isArray(pair) && pair.every((id) => typeof id === 'string' && UUID.test(id)))
    ) {
      return null;
    }
    const origin: LoginOrigin =
      payload.o.k === 'device' && payload.o.d
        ? { kind: 'device', key: payload.o.key, deviceId: payload.o.d }
        : { kind: 'ip', key: payload.o.key };
    return {
      email: payload.e,
      origin,
      candidates: payload.c.map(([tenantId, userId]) => ({ tenantId, userId })),
      expiresAt: new Date(payload.exp),
    };
  }
}
