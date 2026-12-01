import { Injectable } from '@nestjs/common';
import type {
  CreateUserRequestSchema,
  CreateUserResponse,
  MembershipInput,
  MembershipList,
  TemporaryPassword,
  UpdateUserRequestSchema,
  User,
  UserListQueryParsed,
  UserPage,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { AccessDeniedProblem } from '../../core/access/access-denial.js';
import {
  canSeeUser,
  managedUnitList,
  manageRefusal,
  type OperatorScope,
  operatorScope,
} from '../../core/access/admin-scope.js';
import { activeNetworkAdmins, lockNetworkAdmins } from '../../core/access/last-admin.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import { AccessRevocationService } from '../../core/auth/access-revocation.service.js';
import { clearLoginAttemptsOf, originLocksOf } from '../../core/auth/login-attempt-queries.js';
import { generateTemporaryPassword, hashPassword, temporaryPasswordExpiresAt } from '../../core/auth/passwords.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import type {
  ProfessionalCouncil,
  ProfessionalRegistryUpdateRequestSchema,
  ProfessionalRegistryView,
} from '@sl/contracts';
import { ClockService } from '../../core/clock/clock.service.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { ilike } from '../../core/db/search.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { PiiCipher } from '../../core/crypto/pii.js';
import { maskCns } from '@sl/contracts';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { membershipKey, resolveMemberships } from './membership-grants.js';
import { grantsOf, mfaEnrolledIds, toMemberships, toUser, USER_SELECT, type UserRow } from './user-view.js';
import { assertUserCapacity } from '../../core/limits/tenant-limits.js';

export type CreateUserInput = z.output<typeof CreateUserRequestSchema>;
export type ProfessionalRegistryUpdateInput = z.output<typeof ProfessionalRegistryUpdateRequestSchema>;
export type UpdateUserInput = z.output<typeof UpdateUserRequestSchema>;

/** Filtro de visibilidade (3.6.6) para consultas: `undefined` = vê todos. */
export function visibleUsersWhere(scope: OperatorScope): Prisma.UserWhereInput | undefined {
  const managed = managedUnitList(scope);
  return managed === null ? undefined : { memberships: { some: { unitId: { in: managed } } } };
}

/**
 * Usuários e vínculos (M01 4.3) — `admin.users.manage` (guard no controller) + regras de
 * contenção da seção 3.6, todas aqui no backend:
 * - leitura só de quem o operador gerencia (3.6.6); fora disso, `resource.not_found`;
 * - escrita nunca sobre a própria conta (3.6.3) e só sobre alvo contido no alcance do operador
 *   (3.6.4/3.6.5) → `access.cannot_manage_target`;
 * - concessão de papéis contida nas permissões do operador (3.6.2);
 * - o último administrador da rede não é desativado, não perde os vínculos nem tem o MFA
 *   redefinido (2.4.3) → `access.last_admin`.
 * Toda escrita trava a linha do usuário (edições simultâneas) e é auditada na mesma transação.
 */
@Injectable()
export class UsersService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
    private readonly revocation: AccessRevocationService,
    private readonly cursors: CursorCodec,
    private readonly pii: PiiCipher,
  ) {}

  async list(auth: RequestAuth, query: UserListQueryParsed): Promise<UserPage> {
    const scope = operatorScope(auth);
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    // Posição (nome, id) guardada no cursor cifrado: não relê o registro (que pode ter sido
    // renomeado ou saído do alcance do gerente entre as páginas).
    const after = query.cursor ? this.cursors.decodeName('users', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.UserWhereInput[] = [];
      const visible = visibleUsersWhere(scope);
      if (visible) filters.push(visible);
      if (query.status) filters.push({ status: query.status });
      // Vínculo de rede vale para todas as unidades.
      if (query.unitId) filters.push({ memberships: { some: { OR: [{ unitId: query.unitId }, { unitId: null }] } } });
      if (query.roleId) filters.push({ memberships: { some: { roleId: query.roleId } } });
      if (query.q) filters.push({ OR: [{ name: ilike(query.q) }, { email: ilike(query.q) }] });
      if (after) filters.push({ OR: [{ name: { gt: after.name } }, { name: after.name, id: { gt: after.id } }] });
      const rows = await tx.user.findMany({
        where: { AND: filters },
        select: USER_SELECT,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('users', owner, { name: last.name, id: last.id }),
      );
      return { items: await this.views(tx, page.items), nextCursor: page.nextCursor };
    });
  }

  async get(auth: RequestAuth, id: string): Promise<User> {
    const scope = operatorScope(auth);
    return this.db.run(async (tx) => this.view(tx, await this.findVisible(tx, scope, id)));
  }

  async memberships(auth: RequestAuth, id: string): Promise<MembershipList> {
    const scope = operatorScope(auth);
    const row = await this.db.run((tx) => this.findVisible(tx, scope, id));
    return { items: toMemberships(row.memberships) };
  }

  /** Cadastro com senha provisória gerada pelo sistema (exibida uma vez, 72 h, troca obrigatória). */
  async create(auth: RequestAuth, client: ClientInfo, input: CreateUserInput): Promise<CreateUserResponse> {
    const scope = operatorScope(auth);
    const temporaryPassword = generateTemporaryPassword();
    // Hash fora da transação (argon2id leva dezenas de ms).
    const passwordHash = await hashPassword(temporaryPassword);
    const now = this.clock.now();
    const expiresAt = temporaryPasswordExpiresAt(now);

    const user = await this.db.run(async (tx) => {
      const memberships = await resolveMemberships(tx, scope, input.memberships);
      // M15e (ADR-0031): o limite de usuários ativos da rede, com a linha da rede travada.
      await assertUserCapacity(tx, auth.session.tenantId);
      let created: { id: string };
      try {
        created = await tx.user.create({
          data: {
            tenantId: auth.session.tenantId,
            email: input.email,
            name: input.name,
            passwordHash,
            mustChangePassword: true,
            temporaryPasswordExpiresAt: expiresAt,
            passwordChangedAt: now,
            createdAt: now,
          },
          select: { id: true },
        });
      } catch (error) {
        // E-mail é único no sistema inteiro (ADR-0008), inclusive entre tenants.
        if (isUniqueViolation(error)) throw new ProblemException('identity.email_duplicate');
        throw error;
      }
      await tx.membership.createMany({
        data: memberships.map((m) => ({
          tenantId: auth.session.tenantId,
          userId: created.id,
          roleId: m.roleId,
          unitId: m.unitId,
        })),
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'user.created',
          entityType: 'user',
          entityId: created.id,
          entityLabel: input.name,
          changes: {
            name: input.name,
            memberships: memberships.map((m) => ({
              roleId: m.roleId,
              roleName: m.roleName,
              unitId: m.unitId,
              unitName: m.unitName,
            })),
          },
        },
        tx,
      );
      return this.view(tx, await this.load(tx, created.id));
    });
    return {
      user,
      credentials: { temporaryPassword, expiresAt: expiresAt.toISOString() },
    };
  }

  /** Nome e/ou e-mail. Mudar o e-mail revoga todas as sessões e dispositivos confiáveis. */
  async update(auth: RequestAuth, client: ClientInfo, id: string, input: UpdateUserInput): Promise<User> {
    const scope = operatorScope(auth);
    return this.db.run(async (tx) => {
      const target = await this.lockManageable(tx, scope, id);
      const nameChanged = input.name !== undefined && input.name !== target.name;
      const emailChanged = input.email !== undefined && input.email !== target.email.toLowerCase();
      if (!nameChanged && !emailChanged) return this.view(tx, target);
      try {
        await tx.user.update({
          where: { id: target.id },
          data: { ...(nameChanged ? { name: input.name } : {}), ...(emailChanged ? { email: input.email } : {}) },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('identity.email_duplicate');
        throw error;
      }
      const label = nameChanged ? input.name! : target.name;
      if (nameChanged) {
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'user.updated',
            entityType: 'user',
            entityId: target.id,
            entityLabel: label,
            changes: { before: { name: target.name }, after: { name: input.name } },
          },
          tx,
        );
      }
      if (emailChanged) {
        const revoked = await this.revocation.revoke(tx, target.id, 'email_changed');
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'user.email_changed',
            entityType: 'user',
            entityId: target.id,
            entityLabel: label,
            changes: { before: { email: target.email }, after: { email: input.email }, ...revoked },
          },
          tx,
        );
      }
      return this.view(tx, await this.load(tx, target.id));
    });
  }

  /**
   * Nova senha provisória (72 h, troca obrigatória): revoga sessões e dispositivos confiáveis e
   * libera os bloqueios por tentativas — os do login, de todas as origens (a senha anterior deixa
   * de valer), e a janela temporária do MFA. As falhas SEGUIDAS do MFA continuam contando: o teto
   * (`auth.mfa_locked`) só sai com o reset do MFA.
   */
  async resetPassword(auth: RequestAuth, client: ClientInfo, id: string): Promise<TemporaryPassword> {
    const scope = operatorScope(auth);
    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = await hashPassword(temporaryPassword);
    const now = this.clock.now();
    const expiresAt = temporaryPasswordExpiresAt(now);
    await this.db.run(async (tx) => {
      const target = await this.lockManageable(tx, scope, id);
      await tx.user.update({
        where: { id: target.id },
        data: {
          passwordHash,
          mustChangePassword: true,
          temporaryPasswordExpiresAt: expiresAt,
          passwordChangedAt: now,
          mfaLockedUntil: null,
        },
      });
      await clearLoginAttemptsOf(tx, target.id);
      const revoked = await this.revocation.revoke(tx, target.id, 'password_reset_by_admin');
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'user.password_reset_by_admin',
          entityType: 'user',
          entityId: target.id,
          entityLabel: target.name,
          changes: { expiresAt: expiresAt.toISOString(), ...revoked },
        },
        tx,
      );
    });
    return { temporaryPassword, expiresAt: expiresAt.toISOString() };
  }

  /**
   * Redefine o MFA: apaga o autenticador e os códigos de recuperação e encerra TODAS as sessões e
   * dispositivos confiáveis (uma sessão aberta não cadastra o novo autenticador no lugar do
   * titular). O cadastro volta a ser pedido no próximo login.
   */
  async resetMfa(auth: RequestAuth, client: ClientInfo, id: string): Promise<User> {
    const scope = operatorScope(auth);
    return this.db.run(async (tx) => {
      const target = await this.lockManageable(tx, scope, id);
      await lockNetworkAdmins(tx, auth.session.tenantId);
      const admins = await activeNetworkAdmins(tx);
      if (admins.length === 1 && admins[0] === target.id) throw this.lastAdmin(target);
      const hadMfa = (await mfaEnrolledIds(tx, [target.id])).has(target.id);
      await tx.mfaRecoveryCode.deleteMany({ where: { userId: target.id } });
      await tx.mfaTotp.deleteMany({ where: { userId: target.id } });
      // O teto de códigos errados (S8) só sai daqui: o cadastro novo recomeça a contagem.
      await tx.user.update({
        where: { id: target.id },
        data: { mfaFailedAttempts: 0, mfaLockedUntil: null, mfaLastFailedAt: null },
      });
      const revoked = await this.revocation.revoke(tx, target.id, 'mfa_reset');
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'user.mfa_reset',
          entityType: 'user',
          entityId: target.id,
          entityLabel: target.name,
          changes: { hadMfa, ...revoked },
        },
        tx,
      );
      return this.view(tx, await this.load(tx, target.id));
    });
  }

  /** Desativa (revoga sessões e dispositivos) ou reativa. Idempotente. */
  async setStatus(auth: RequestAuth, client: ClientInfo, id: string, status: 'active' | 'disabled'): Promise<User> {
    const scope = operatorScope(auth);
    return this.db.run(async (tx) => {
      const target = await this.lockManageable(tx, scope, id);
      if (target.status === status) return this.view(tx, target);
      if (status === 'active') {
        await assertUserCapacity(tx, auth.session.tenantId);
        await tx.user.update({ where: { id: target.id }, data: { status } });
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'user.reactivated',
            entityType: 'user',
            entityId: target.id,
            entityLabel: target.name,
          },
          tx,
        );
        return this.view(tx, await this.load(tx, target.id));
      }
      await this.keepingNetworkAdmin(tx, auth, target, () =>
        tx.user.update({ where: { id: target.id }, data: { status } }),
      );
      const revoked = await this.revocation.revoke(tx, target.id, 'user_disabled');
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'user.deactivated',
          entityType: 'user',
          entityId: target.id,
          entityLabel: target.name,
          changes: revoked,
        },
        tx,
      );
      return this.view(tx, await this.load(tx, target.id));
    });
  }

  /** Substitui todos os vínculos (mantém os que continuam, com o mesmo id). */
  async replaceMemberships(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    inputs: readonly MembershipInput[],
  ): Promise<MembershipList> {
    const scope = operatorScope(auth);
    const row = await this.db.run(async (tx) => {
      const target = await this.lockManageable(tx, scope, id, { ownMemberships: true });
      const currentKeys = new Set(
        target.memberships.map((m) => membershipKey({ roleId: m.role.id, unitId: m.unitId })),
      );
      // Vínculo que já existe (inclusive em unidade desativada) pode ser mantido; só os novos
      // passam pela recusa de unidade inativa.
      const wanted = await resolveMemberships(tx, scope, inputs, { existing: currentKeys });
      const wantedKeys = new Set(wanted.map(membershipKey));
      const removed = target.memberships.filter(
        (m) => !wantedKeys.has(membershipKey({ roleId: m.role.id, unitId: m.unitId })),
      );
      const added = wanted.filter((m) => !currentKeys.has(membershipKey(m)));
      if (removed.length === 0 && added.length === 0) return target;

      await this.keepingNetworkAdmin(tx, auth, target, async () => {
        if (removed.length > 0) await tx.membership.deleteMany({ where: { id: { in: removed.map((m) => m.id) } } });
        if (added.length > 0) {
          await tx.membership.createMany({
            data: added.map((m) => ({
              tenantId: auth.session.tenantId,
              userId: target.id,
              roleId: m.roleId,
              unitId: m.unitId,
            })),
          });
        }
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'user.memberships_replaced',
          entityType: 'membership',
          entityId: target.id,
          entityLabel: target.name,
          changes: {
            added: added.map((m) => ({
              roleId: m.roleId,
              roleName: m.roleName,
              unitId: m.unitId,
              unitName: m.unitName,
            })),
            removed: removed.map((m) => ({
              roleId: m.role.id,
              roleName: m.role.name,
              unitId: m.unitId,
              unitName: m.unit?.name ?? null,
            })),
          },
        },
        tx,
      );
      return this.load(tx, target.id);
    });
    return { items: toMemberships(row.memberships) };
  }

  // ------------------------------------------------------------------ regras

  private async load(tx: TenantTransactionClient, id: string): Promise<UserRow> {
    return tx.user.findUniqueOrThrow({ where: { id }, select: USER_SELECT });
  }

  private async view(tx: TenantTransactionClient, row: UserRow): Promise<User> {
    const [user] = await this.views(tx, [row]);
    return user!;
  }

  private async views(tx: TenantTransactionClient, rows: readonly UserRow[]): Promise<User[]> {
    const ids = rows.map((r) => r.id);
    const now = this.clock.now();
    const enrolled = await mfaEnrolledIds(tx, ids);
    const originLocks = await originLocksOf(tx, ids, now);
    // RLS: a única linha visível de `tenants` é a da rede da transação.
    const tenant = await tx.tenant.findFirst({ select: { mfaRequiredForAll: true } });
    const forAll = tenant?.mfaRequiredForAll ?? false;
    return rows.map((row) => toUser(row, enrolled.has(row.id), now, originLocks.get(row.id) ?? null, forAll));
  }

  /** Usuário visível ao operador (3.6.6); inexistente, de outro tenant ou fora do alcance → 404. */
  private async findVisible(tx: TenantTransactionClient, scope: OperatorScope, id: string): Promise<UserRow> {
    const row = await tx.user.findUnique({ where: { id }, select: USER_SELECT });
    if (!row || !canSeeUser(scope, grantsOf(row.memberships))) throw new ProblemException('resource.not_found');
    return row;
  }

  /**
   * Trava a linha do alvo e aplica as regras de escrita: visível (404), não é a própria conta
   * (`access.cannot_edit_own_memberships` nos vínculos, `access.cannot_manage_target` no resto)
   * e contido no alcance do operador (`access.cannot_manage_target`).
   *
   * As regras e quem chama usam SEMPRE `target.id`, o id canônico vindo do banco: o Postgres acha
   * a linha com o UUID em qualquer caixa, mas a regra da própria conta compara texto
   * (`/users/<PRÓPRIO-ID-EM-MAIÚSCULAS>` não pode passar por outra pessoa).
   */
  // ================================================================ registro profissional (M08)

  /** O registro profissional (COREN e afins) de um usuário que quem opera gerencia. */
  async professionalRegistry(auth: RequestAuth, id: string): Promise<ProfessionalRegistryView> {
    const scope = operatorScope(auth);
    return this.db.run(async (tx) => {
      const target = await this.lockManageable(tx, scope, id);
      return { registry: await this.registryOf(tx, auth.session.tenantId, target.id) };
    });
  }

  /**
   * Cadastra, troca ou remove (`null`) o registro profissional; a aplicação de vacina o exige (ADR-0013). O CNS do
   * vacinador (0.22.0, envio à RNDS) vai cifrado: ausente mantém o atual, `null` remove. Nunca na auditoria.
   */
  async setProfessionalRegistry(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: ProfessionalRegistryUpdateInput,
  ): Promise<ProfessionalRegistryView> {
    const scope = operatorScope(auth);
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const target = await this.lockManageable(tx, scope, id);
      let cnsChanged = false;
      if (input.registry) {
        const { cns, ...registry } = input.registry;
        const owner = { tenantId, userId: target.id };
        const current = await tx.professionalRegistry.findUnique({ where: { tenantId_userId: owner } });
        const currentCns = current?.cnsCiphertext ? this.pii.openProfessionalCns(owner, current.cnsCiphertext) : null;
        const nextCns = cns === undefined ? currentCns : cns;
        cnsChanged = nextCns !== currentCns;
        const data = {
          ...registry,
          // Mesmo CNS: o texto cifrado fica como está (a aplicação compara a cópia byte a byte).
          cnsCiphertext: cnsChanged
            ? nextCns === null
              ? null
              : this.pii.sealProfessionalCns(owner, nextCns)
            : (current?.cnsCiphertext ?? null),
          updatedAt: this.clock.now(),
          updatedBy: auth.user.id,
        };
        await tx.professionalRegistry.upsert({
          where: { tenantId_userId: owner },
          create: { ...owner, ...data },
          update: data,
        });
      } else {
        await tx.professionalRegistry.deleteMany({ where: { userId: target.id } });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'user.professional_registry_updated',
          entityType: 'user',
          entityId: target.id,
          entityLabel: target.name,
          changes: input.registry
            ? { council: input.registry.council, uf: input.registry.uf, cnsChanged, removed: false }
            : { removed: true },
        },
        tx,
      );
      return { registry: await this.registryOf(tx, tenantId, target.id) };
    });
  }

  private async registryOf(tx: TenantTransactionClient, tenantId: string, userId: string) {
    const row = await tx.professionalRegistry.findUnique({ where: { tenantId_userId: { tenantId, userId } } });
    if (!row) return null;
    const cns = row.cnsCiphertext ? this.pii.openProfessionalCns({ tenantId, userId }, row.cnsCiphertext) : null;
    return {
      council: row.council as ProfessionalCouncil,
      number: row.number,
      uf: row.uf,
      cnsHint: cns === null ? null : maskCns(cns),
    };
  }

  private async lockManageable(
    tx: TenantTransactionClient,
    scope: OperatorScope,
    id: string,
    options: { ownMemberships?: boolean } = {},
  ): Promise<UserRow> {
    // `FOR NO KEY UPDATE`, não `FOR UPDATE`: a auditoria de OUTRA transação que tenha este usuário
    // como autor (FK actor_user_id → `FOR KEY SHARE`) não pode esperar por esta trava — dois
    // administradores agindo um sobre o outro ao mesmo tempo entrariam em deadlock.
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const target = await this.findVisible(tx, scope, id);
    const entity = { type: 'user' as const, id: target.id, label: target.name };
    if (options.ownMemberships && target.id === scope.userId) {
      throw new AccessDeniedProblem('access.cannot_edit_own_memberships', { details: { rule: 'self' }, entity });
    }
    const refusal = manageRefusal(scope, target.id, grantsOf(target.memberships));
    if (refusal) throw new AccessDeniedProblem('access.cannot_manage_target', { details: { rule: refusal }, entity });
    return target;
  }

  /**
   * Executa uma mudança que pode tirar alguém do conjunto de administradores da rede (2.4.3) sob
   * a trava do tenant; se a rede ficaria sem nenhum administrador ativo, desfaz com
   * `access.last_admin`.
   */
  private async keepingNetworkAdmin(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    target: UserRow,
    change: () => Promise<unknown>,
  ): Promise<void> {
    await lockNetworkAdmins(tx, auth.session.tenantId);
    const before = await activeNetworkAdmins(tx);
    await change();
    if (before.length > 0 && (await activeNetworkAdmins(tx)).length === 0) throw this.lastAdmin(target);
  }

  private lastAdmin(target: UserRow): AccessDeniedProblem {
    return new AccessDeniedProblem('access.last_admin', {
      details: { rule: 'last_admin' },
      entity: { type: 'user', id: target.id, label: target.name },
    });
  }
}
