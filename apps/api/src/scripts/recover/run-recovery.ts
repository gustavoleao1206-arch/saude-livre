import { EmailSchema, type UserStatus } from '@sl/contracts';
import {
  SYSTEM_ROLES,
  type SystemRoleKey,
  syncSystemRoles,
  systemRolePermissions,
} from '../../core/access/system-roles.js';
import { clearLoginAttemptsOf, originLocksOf } from '../../core/auth/login-attempt-queries.js';
import { generateTemporaryPassword, hashPassword, temporaryPasswordExpiresAt } from '../../core/auth/passwords.js';
import { findAuthUsersByEmail } from '../../core/tenancy/auth-lookup.service.js';
import { lockedTenantPhase, type TenantPhase } from '../../core/tenancy/tenant-active.js';
import { runInTenantTransaction, type TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../generated/prisma/client.js';

/** E-mail ausente ou malformado (nada foi consultado nem gravado). */
export class RecoveryInputError extends Error {
  override readonly name = 'RecoveryInputError';
}

/** Recusa sem gravar nada: e-mail sem usuário, ou usuário diferente do confirmado. */
export class RecoveryRefusedError extends Error {
  override readonly name = 'RecoveryRefusedError';
}

/**
 * Permissões padrão do papel `network_admin` (o catálogo inteiro), devolvidas pela recuperação.
 * Não bastam as duas da regra 2.4.3 (`admin.users.manage` e `admin.roles.manage`): só quem tem
 * uma permissão na rede a inclui num papel ou concede (3.6.2), e só altera um papel quem tem todas
 * as permissões dele. Uma permissão que tenha saído do papel (dado antigo, código novo do catálogo)
 * não voltaria pelo painel. A recuperação só ACRESCENTA: nada é retirado do papel.
 */
export const networkAdminDefaultPermissions = (): string[] =>
  systemRolePermissions(SYSTEM_ROLES.find((role) => role.key === 'network_admin')!);

const ORIGIN = 'admin:recover';
const REVOKE_REASON = 'admin_recover';
const DEFAULT_TIMEZONE = 'America/Sao_Paulo';

/** Situação da conta exibida antes da confirmação no terminal. */
export interface RecoveryTarget {
  tenant: { id: string; name: string };
  user: { id: string; name: string; email: string; status: UserStatus };
  /** Tem vínculo de rede no papel `network_admin`. */
  isNetworkAdmin: boolean;
  mfaEnrolled: boolean;
  activeSessions: number;
  activeTrustedDevices: number;
  /** Bloqueio por tentativas mais longo ainda vigente (MFA ou login por origem). */
  lockedUntil: Date | null;
}

export interface RecoveryActions {
  reactivated: boolean;
  membershipCreated: boolean;
  /** Papéis do sistema que não existiam no tenant e foram criados. */
  systemRolesCreated: SystemRoleKey[];
  /** Permissões padrão que faltavam e foram devolvidas ao papel `network_admin`. */
  permissionsRestored: string[];
  mfaRemoved: boolean;
  recoveryCodesRemoved: number;
  sessionsRevoked: number;
  trustedDevicesRevoked: number;
}

export interface RecoveryResult {
  tenant: { id: string; name: string };
  user: { id: string; name: string; email: string };
  /** Fuso da primeira unidade (para exibir a validade). */
  timezone: string;
  actions: RecoveryActions;
  /** Exibida UMA vez; só o hash argon2id fica no banco. */
  credentials: { temporaryPassword: string; expiresAt: Date };
}

function parseEmail(raw: string): string {
  const parsed = EmailSchema.safeParse(raw);
  if (!parsed.success) throw new RecoveryInputError('E-mail inválido.');
  return parsed.data;
}

/**
 * Localiza a conta pelo e-mail com a mesma função do login (`auth_find_users_by_email`, ADR-0008 revisto pelo
 * ADR-0028). O e-mail é único POR REDE (M15b): com conta em mais de uma rede, `tenantSlug` escolhe qual. Daí em diante
 * tudo roda na transação de tenant, sob o RLS.
 */
async function locate(
  owner: PrismaClient,
  rawEmail: string,
  tenantSlug?: string,
): Promise<{ userId: string; tenantId: string }> {
  const email = parseEmail(rawEmail);
  const found = await findAuthUsersByEmail(owner, email);
  if (found.length === 0) {
    // ADR-0034: a busca do login não acha as contas da rede lacrada (nada grava nela): a recusa diz o porquê.
    const slug = tenantSlug?.trim();
    const [closed] = slug
      ? await owner.$queryRaw<{ name: string }[]>`
          SELECT name FROM tenants
          WHERE slug = ${slug}
            AND (sealing_started_at IS NOT NULL OR closed_at IS NOT NULL OR purge_started_at IS NOT NULL)`
      : [];
    if (closed) refuseSealed(closed.name, 'closed');
    throw new RecoveryRefusedError('Nenhum usuário com este e-mail neste banco. Nada foi gravado.');
  }
  const slugs = new Map<string, string>();
  for (const account of found) {
    const [row] = await owner.$queryRaw<{ slug: string }[]>`
      SELECT slug FROM tenants WHERE id = ${account.tenantId}::uuid`;
    if (row) slugs.set(account.tenantId, row.slug);
  }
  const slug = tenantSlug?.trim();
  if (slug) {
    const account = found.find((a) => slugs.get(a.tenantId) === slug);
    if (!account) {
      throw new RecoveryRefusedError(`Nenhum usuário com este e-mail na rede "${slug}". Nada foi gravado.`);
    }
    return { userId: account.id, tenantId: account.tenantId };
  }
  if (found.length > 1) {
    throw new RecoveryRefusedError(
      `Este e-mail tem conta em ${found.length} redes (${[...slugs.values()].sort().join(', ')}): informe qual com ` +
        '--tenant <identificador>. Nada foi gravado.',
    );
  }
  return { userId: found[0]!.id, tenantId: found[0]!.tenantId };
}

/**
 * (ADR-0034) A fase da rede no encerramento, com a linha dela travada (`FOR SHARE`) na transação que vai gravar: a marca
 * do lacre espera a recuperação terminar, ou a recuperação já a enxerga.
 */
async function phaseOf(tx: TenantTransactionClient, tenantId: string): Promise<{ name: string; phase: TenantPhase }> {
  const row = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true } });
  return { name: row.name, phase: await lockedTenantPhase(tx, tenantId) };
}

/**
 * (ADR-0034) A rede encerrada (lacrada), em eliminação ou eliminada não recebe recuperação: a conta e os vínculos não
 * estão mais em uso, e o que fosse gravado sumiria na eliminação sem estar no arquivo. O caminho é a reativação, que
 * desfaz o lacre.
 */
function refuseSealed(name: string, phase: TenantPhase): void {
  if (phase === 'sealing' || phase === 'closed' || phase === 'purging' || phase === 'purged') {
    throw new RecoveryRefusedError(
      `A rede "${name}" está encerrada (${
        phase === 'sealing' ? 'o lacre está em curso' : phase === 'closed' ? 'lacrada' : 'eliminação começada ou feita'
      }, ` +
        'ADR-0034): a recuperação não grava nela. Se a rede precisa de acesso, a plataforma a reativa ' +
        '(tenant-reactivate), o que desfaz o lacre. Nada foi gravado.',
    );
  }
}

async function readTarget(tx: TenantTransactionClient, tenantId: string, userId: string): Promise<RecoveryTarget> {
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { id: true, name: true } });
  const user = await tx.user.findUniqueOrThrow({
    where: { id: userId },
    select: { id: true, name: true, email: true, status: true, mfaLockedUntil: true },
  });
  const now = new Date();
  const originLock = (await originLocksOf(tx, [userId], now)).get(userId) ?? null;
  const locks = [user.mfaLockedUntil, originLock].filter((d): d is Date => d !== null && d > now);
  const adminMembership = await tx.membership.findFirst({
    where: { userId, unitId: null, role: { systemKey: 'network_admin' } },
    select: { id: true },
  });
  const totp = await tx.mfaTotp.findUnique({
    where: { tenantId_userId: { tenantId, userId } },
    select: { userId: true },
  });
  return {
    tenant,
    user: { id: user.id, name: user.name, email: user.email, status: user.status as UserStatus },
    isNetworkAdmin: adminMembership !== null,
    mfaEnrolled: totp !== null,
    activeSessions: await tx.session.count({ where: { userId, revokedAt: null, expiresAt: { gt: new Date() } } }),
    activeTrustedDevices: await tx.trustedDevice.count({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    }),
    lockedUntil: locks.length === 0 ? null : new Date(Math.max(...locks.map((d) => d.getTime()))),
  };
}

/** Descreve a conta a recuperar, sem gravar nada (prévia para a confirmação no terminal). */
export async function findRecoveryTarget(
  owner: PrismaClient,
  rawEmail: string,
  tenantSlug?: string,
): Promise<RecoveryTarget> {
  const { userId, tenantId } = await locate(owner, rawEmail, tenantSlug);
  return runInTenantTransaction(owner, { tenantId }, async (tx) => {
    const { name, phase } = await phaseOf(tx, tenantId);
    refuseSealed(name, phase);
    return readTarget(tx, tenantId, userId);
  });
}

/**
 * Recuperação local de lock-out do administrador (M01, 2.5 e riscos): sem e-mail e com a
 * regra 2.4.3, ninguém pelo painel redefine o MFA do último administrador. Roda com o papel
 * de migração (sl_owner), sujeito ao RLS como a API, e numa ÚNICA transação de tenant:
 * - nova senha provisória de 72 h (troca obrigatória), conta reativada e desbloqueada;
 * - MFA apagado (TOTP e códigos de recuperação): o cadastro é refeito no próximo acesso;
 * - sessões e dispositivos confiáveis revogados;
 * - vínculo de rede no papel `network_admin` garantido, com todas as permissões padrão dele;
 * - eventos de auditoria sem ator, com `changes.origin = 'admin:recover'`.
 *
 * `expectedUserId` amarra a execução à conta mostrada na confirmação.
 */
export async function runAdminRecovery(
  owner: PrismaClient,
  input: { email: string; expectedUserId?: string; tenantSlug?: string },
  now: Date = new Date(),
): Promise<RecoveryResult> {
  const { userId, tenantId } = await locate(owner, input.email, input.tenantSlug);
  if (input.expectedUserId !== undefined && input.expectedUserId !== userId) {
    throw new RecoveryRefusedError('O e-mail agora aponta para outra conta. Nada foi gravado; rode de novo.');
  }

  // Hash fora da transação (argon2id leva dezenas de ms).
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  const expiresAt = temporaryPasswordExpiresAt(now);

  const recovered = await runInTenantTransaction(
    owner,
    { tenantId },
    async (tx) => {
      // Trava a conta: duas recuperações (ou um login) simultâneas não se intercalam.
      const locked = await tx.$queryRaw<{ id: string; status: string }[]>`
        SELECT id::text AS id, status FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
      const current = locked[0];
      if (!current) throw new RecoveryRefusedError('A conta deixou de existir. Nada foi gravado.');
      const lifecycle = await phaseOf(tx, tenantId);
      refuseSealed(lifecycle.name, lifecycle.phase);

      const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, email: true } });
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { id: true, name: true } });
      const firstUnit = await tx.unit.findFirst({ orderBy: { createdAt: 'asc' }, select: { timezone: true } });

      // Papel de administrador da rede (criado com os demais papéis do sistema se faltar).
      let systemRolesCreated: SystemRoleKey[] = [];
      let adminRole = await tx.role.findFirst({
        where: { tenantId, systemKey: 'network_admin' },
        select: { id: true, name: true },
      });
      if (!adminRole) {
        systemRolesCreated = (await syncSystemRoles(tx, tenantId)).created;
        adminRole = await tx.role.findFirstOrThrow({
          where: { tenantId, systemKey: 'network_admin' },
          select: { id: true, name: true },
        });
      }
      const granted = new Set(
        (await tx.rolePermission.findMany({ where: { roleId: adminRole.id }, select: { permissionCode: true } })).map(
          (p) => p.permissionCode,
        ),
      );
      // Só códigos já semeados no banco (`db:seed`): um catálogo desatualizado não impede a recuperação.
      const seeded = new Set((await tx.permission.findMany({ select: { code: true } })).map((p) => p.code));
      const permissionsRestored = networkAdminDefaultPermissions().filter(
        (code) => seeded.has(code) && !granted.has(code),
      );
      if (permissionsRestored.length > 0) {
        await tx.rolePermission.createMany({
          data: permissionsRestored.map((permissionCode) => ({ tenantId, roleId: adminRole.id, permissionCode })),
        });
      }

      const membership = await tx.membership.findFirst({
        where: { userId, roleId: adminRole.id, unitId: null },
        select: { id: true },
      });
      if (!membership) {
        await tx.membership.create({ data: { tenantId, userId, roleId: adminRole.id, unitId: null } });
      }

      const reactivated = current.status !== 'active';
      await tx.user.update({
        where: { id: userId },
        data: {
          status: 'active',
          passwordHash,
          mustChangePassword: true,
          temporaryPasswordExpiresAt: expiresAt,
          passwordChangedAt: now,
          mfaFailedAttempts: 0,
          mfaLockedUntil: null,
          mfaLastFailedAt: null,
        },
      });
      // Bloqueios do login (todas as origens) e a contagem por e-mail da conta.
      await clearLoginAttemptsOf(tx, userId);

      const totp = await tx.mfaTotp.deleteMany({ where: { userId } });
      const codes = await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
      const sessions = await tx.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now, revokeReason: REVOKE_REASON },
      });
      const devices = await tx.trustedDevice.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });

      const actions: RecoveryActions = {
        reactivated,
        membershipCreated: !membership,
        systemRolesCreated,
        permissionsRestored,
        mfaRemoved: totp.count > 0 || codes.count > 0,
        recoveryCodesRemoved: codes.count,
        sessionsRevoked: sessions.count,
        trustedDevicesRevoked: devices.count,
      };
      // ADR-0034: na rede em encerramento, só a senha e o MFA passam pelo lacre (são as colunas e as ações do acesso).
      // Reativar a conta, recriar o vínculo, criar papéis ou devolver permissões mudariam dados que estão (ou estarão)
      // na exportação final: a recusa desfaz tudo o que esta transação fez.
      if (lifecycle.phase === 'closing') {
        const beyond = [
          ...(reactivated ? ['reativar a conta'] : []),
          ...(actions.membershipCreated ? ['recriar o vínculo de administrador da rede'] : []),
          ...(systemRolesCreated.length > 0 ? ['criar os papéis do sistema que faltam'] : []),
          ...(permissionsRestored.length > 0 ? ['devolver permissões ao papel de administrador'] : []),
        ];
        if (beyond.length > 0) {
          throw new RecoveryRefusedError(
            `A rede "${lifecycle.name}" está em encerramento (ADR-0034): a recuperação só pode redefinir a senha e o ` +
              `MFA, e esta conta precisaria também de: ${beyond.join('; ')}. Isso mudaria dados que estão na ` +
              'exportação final. Cancele o encerramento (platform tenant-reactivate), recupere o acesso e recomece ' +
              'o encerramento. Nada foi gravado.',
          );
        }
      }

      // Auditoria sem ator (comando local) e sem e-mail ou senha (rótulo = nome).
      const onUser = { tenantId, outcome: 'success', entityType: 'user', entityId: userId, entityLabel: user.name };
      await tx.auditEvent.createMany({
        data: [
          ...(permissionsRestored.length > 0
            ? [
                {
                  tenantId,
                  action: 'role.updated',
                  outcome: 'success',
                  entityType: 'role',
                  entityId: adminRole.id,
                  entityLabel: adminRole.name,
                  changes: { origin: ORIGIN, permissionsAdded: permissionsRestored },
                },
              ]
            : []),
          ...(reactivated
            ? [
                {
                  ...onUser,
                  action: 'user.reactivated',
                  changes: { origin: ORIGIN, status: { before: current.status, after: 'active' } },
                },
              ]
            : []),
          ...(actions.membershipCreated
            ? [
                {
                  ...onUser,
                  action: 'user.memberships_replaced',
                  changes: { origin: ORIGIN, rolesAdded: ['network_admin'] },
                },
              ]
            : []),
          {
            ...onUser,
            action: 'user.password_reset_by_admin',
            changes: {
              origin: ORIGIN,
              sessionsRevoked: sessions.count,
              trustedDevicesRevoked: devices.count,
              unlocked: true,
            },
          },
          ...(actions.mfaRemoved
            ? [{ ...onUser, action: 'user.mfa_reset', changes: { origin: ORIGIN, recoveryCodesRemoved: codes.count } }]
            : []),
        ],
      });

      return {
        tenant,
        user: { id: userId, name: user.name, email: user.email },
        timezone: firstUnit?.timezone ?? DEFAULT_TIMEZONE,
        actions,
      };
    },
    { timeout: 30_000 },
  );

  return { ...recovered, credentials: { temporaryPassword, expiresAt } };
}
