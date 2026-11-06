import { Injectable } from '@nestjs/common';
import type { AuthStatus, UserStatus } from '@sl/contracts';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Passo pendente de uma sessão pré-autenticação (nulo = sessão completa). */
export type PendingAuthStep = Exclude<AuthStatus, 'authenticated'>;

/** Dados mínimos do usuário para conferir a senha no login (ADR-0008). */
export interface AuthUserLookup {
  readonly id: string;
  readonly tenantId: string;
  readonly passwordHash: string;
  readonly status: UserStatus;
  readonly lockedUntil: Date | null;
  readonly failedAttempts: number;
}

/** Dados mínimos da sessão para o SessionGuard decidir antes de conhecer o tenant (ADR-0008). */
export interface AuthSessionLookup {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly authStep: PendingAuthStep | null;
  readonly activeUnitId: string | null;
  readonly idleExpiresAt: Date;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
}

interface UserRow {
  id: string;
  tenant_id: string;
  password_hash: string;
  status: UserStatus;
  locked_until: Date | null;
  failed_attempts: number;
}

interface SessionRow {
  id: string;
  tenant_id: string;
  user_id: string;
  auth_step: PendingAuthStep | null;
  active_unit_id: string | null;
  idle_expires_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
}

/** HMAC-SHA256 do token: sempre 32 bytes. */
const TOKEN_HASH_BYTES = 32;

/**
 * Localiza o usuário pelo e-mail (citext, único no sistema) pela função SECURITY DEFINER
 * `auth_find_user_by_email`. Único ponto, junto com `findAuthSessionByTokenHash`, em que o
 * papel da aplicação lê dados de tenant sem `app.tenant_id`.
 */
export async function findAuthUserByEmail(client: PrismaClient, email: string): Promise<AuthUserLookup | null> {
  const rows = await client.$queryRaw<UserRow[]>`
    SELECT id, tenant_id, password_hash, status, locked_until, failed_attempts
    FROM auth_find_user_by_email(${email})`;
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    tenantId: row.tenant_id,
    passwordHash: row.password_hash,
    status: row.status,
    lockedUntil: row.locked_until,
    failedAttempts: row.failed_attempts,
  };
}

/** Localiza a sessão pelo HMAC do token (função SECURITY DEFINER `auth_find_session`). */
export async function findAuthSessionByTokenHash(
  client: PrismaClient,
  tokenHash: Uint8Array,
): Promise<AuthSessionLookup | null> {
  if (tokenHash.byteLength !== TOKEN_HASH_BYTES) return null;
  const rows = await client.$queryRaw<SessionRow[]>`
    SELECT id, tenant_id, user_id, auth_step, active_unit_id, idle_expires_at, expires_at, revoked_at
    FROM auth_find_session(${tokenHash})`;
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    tenantId: row.tenant_id,
    userId: row.user_id,
    authStep: row.auth_step,
    activeUnitId: row.active_unit_id,
    idleExpiresAt: row.idle_expires_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  };
}

/**
 * Caminho explícito e mínimo para as duas funções SECURITY DEFINER do login (ADR-0008).
 * Usado só pelo login e pelo SessionGuard (C-02); o resto da API usa o TenantDb.
 */
@Injectable()
export class AuthLookupService {
  constructor(private readonly prisma: PrismaService) {}

  findUserByEmail(email: string): Promise<AuthUserLookup | null> {
    return findAuthUserByEmail(this.prisma, email);
  }

  findSessionByTokenHash(tokenHash: Uint8Array): Promise<AuthSessionLookup | null> {
    return findAuthSessionByTokenHash(this.prisma, tokenHash);
  }
}
