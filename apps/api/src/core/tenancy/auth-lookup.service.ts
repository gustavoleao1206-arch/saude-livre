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

/** O link da redefinição de senha por e-mail, antes de se conhecer a rede (ADR-0035). */
export interface PasswordResetLookup {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly expiresAt: Date;
  readonly usedAt: Date | null;
  readonly invalidatedAt: Date | null;
}

interface PasswordResetRow {
  id: string;
  tenant_id: string;
  user_id: string;
  expires_at: Date;
  used_at: Date | null;
  invalidated_at: Date | null;
}

/** HMAC-SHA256 do token: sempre 32 bytes. */
const TOKEN_HASH_BYTES = 32;

/** Teto de contas com o mesmo e-mail que o login confere (M15b, ADR-0028; o `LIMIT` da função). */
export const MAX_ACCOUNTS_PER_EMAIL = 5;

/**
 * As contas com o e-mail (citext, único POR REDE desde o M15b, ADR-0028) em todas as redes, até
 * `MAX_ACCOUNTS_PER_EMAIL` (as de uso mais recente), pela função SECURITY DEFINER `auth_find_users_by_email`. Único
 * ponto, junto com `findAuthSessionByTokenHash`, em que o papel da aplicação lê dados de tenant sem `app.tenant_id`.
 */
export async function findAuthUsersByEmail(client: PrismaClient, email: string): Promise<AuthUserLookup[]> {
  const rows = await client.$queryRaw<UserRow[]>`
    SELECT id, tenant_id, password_hash, status FROM auth_find_users_by_email(${email})`;
  return rows.slice(0, MAX_ACCOUNTS_PER_EMAIL).map((row) => ({
    id: row.id,
    tenantId: row.tenant_id,
    passwordHash: row.password_hash,
    status: row.status,
  }));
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
 * O link da redefinição de senha pelo HMAC do token (função SECURITY DEFINER `auth_find_password_reset`, ADR-0035).
 * Devolve também os vencidos, usados e invalidados: quem chama responde o mesmo erro para todos.
 */
export async function findPasswordResetByTokenHash(
  client: PrismaClient,
  tokenHash: Uint8Array,
): Promise<PasswordResetLookup | null> {
  if (tokenHash.byteLength !== TOKEN_HASH_BYTES) return null;
  const rows = await client.$queryRaw<PasswordResetRow[]>`
    SELECT id, tenant_id, user_id, expires_at, used_at, invalidated_at FROM auth_find_password_reset(${tokenHash})`;
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    tenantId: row.tenant_id,
    userId: row.user_id,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    invalidatedAt: row.invalidated_at,
  };
}

/**
 * Caminho explícito e mínimo para as funções SECURITY DEFINER do login (ADR-0008): as contas do e-mail, a sessão do
 * cookie e o link da redefinição de senha (ADR-0035). Usado só pela autenticação e pelo SessionGuard (C-02); o resto
 * da API usa o TenantDb.
 */
@Injectable()
export class AuthLookupService {
  constructor(private readonly prisma: PrismaService) {}

  findUsersByEmail(email: string): Promise<AuthUserLookup[]> {
    return findAuthUsersByEmail(this.prisma, email);
  }

  findSessionByTokenHash(tokenHash: Uint8Array): Promise<AuthSessionLookup | null> {
    return findAuthSessionByTokenHash(this.prisma, tokenHash);
  }

  findPasswordResetByTokenHash(tokenHash: Uint8Array): Promise<PasswordResetLookup | null> {
    return findPasswordResetByTokenHash(this.prisma, tokenHash);
  }
}
