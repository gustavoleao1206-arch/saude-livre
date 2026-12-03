import { Inject, Injectable } from '@nestjs/common';
import {
  buildIcs,
  CALENDAR_FEED_FUTURE_DAYS,
  CALENDAR_FEED_PAST_DAYS,
  CALENDAR_FEED_PATH_PREFIX,
  CALENDAR_FEED_TOKEN_PATTERN,
  CALENDAR_FEED_VALID_DAYS,
  type CalendarFeed,
  type CalendarFeedCreated,
  type CalendarFeedCreateRequest,
  type CalendarFeedAdminList,
  type CalendarFeedList,
  calendarEventSummary,
} from '@sl/contracts';
import { AccessService } from '../../core/access/access.service.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import { TokenHasher } from '../../core/auth/auth-crypto.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { MessageLookupService } from '../../core/maintenance/message-lookup.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { CalendarFeed as FeedRow } from '../../generated/prisma/client.js';
import { ACTIVE } from '../appointments/appointment-rules.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { requireUnit } from '../stock/stock-reads.service.js';

const DAY = 86_400_000;

/**
 * M07 — link de assinatura .ics de cada funcionário (M07-calendario-externo.md, CE1 a CE5). Quem tem
 * `appointments.read` na unidade gera, renova e revoga o próprio link; o endereço aparece uma vez e o banco guarda
 * só o HMAC do token. O feed (sem sessão) confere o hash, a validade, o usuário ativo e a permissão na unidade a cada
 * busca: sem o acesso, o link é revogado ("access_lost"). O evento leva só "Agendamento · <unidade>" (CE2).
 */
@Injectable()
export class CalendarFeedsService {
  constructor(
    private readonly db: TenantDb,
    private readonly tokens: TokenHasher,
    private readonly lookup: MessageLookupService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'APP_ORIGIN'>,
  ) {}

  async list(auth: RequestAuth): Promise<CalendarFeedList> {
    const rows = await this.db.run((tx) =>
      tx.calendarFeed.findMany({ where: { userId: auth.user.id }, orderBy: { createdAt: 'desc' }, take: 50 }),
    );
    return { items: rows.map((r) => this.view(auth, r)) };
  }

  async create(auth: RequestAuth, client: ClientInfo, input: CalendarFeedCreateRequest): Promise<CalendarFeedCreated> {
    requireUnit(auth, input.unitId, 'appointments.read', 'assinar a agenda');
    return this.db.run((tx) => this.issue(tx, auth, client, input.unitId, null));
  }

  /** Revoga o link (motivo "renewed") e gera outro na mesma unidade, numa transação. */
  async renew(auth: RequestAuth, client: ClientInfo, id: string): Promise<CalendarFeedCreated> {
    return this.db.run(async (tx) => {
      const feed = await this.ownActive(tx, auth, id);
      requireUnit(auth, feed.unitId, 'appointments.read', 'assinar a agenda');
      await tx.calendarFeed.update({
        where: { id: feed.id },
        data: { revokedAt: this.clock.now(), revokedBy: auth.user.id, revokeReason: 'renewed' },
      });
      return this.issue(tx, auth, client, feed.unitId, feed.id);
    });
  }

  async revoke(auth: RequestAuth, client: ClientInfo, id: string): Promise<CalendarFeed> {
    return this.db.run(async (tx) => {
      const feed = await this.ownActive(tx, auth, id);
      const updated = await tx.calendarFeed.update({
        where: { id: feed.id },
        data: { revokedAt: this.clock.now(), revokedBy: auth.user.id, revokeReason: 'user' },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'calendar_feed.revoked',
          entityType: 'calendar_feed',
          entityId: feed.id,
          entityLabel: null,
          changes: { unitId: feed.unitId, reason: 'user' },
        },
        tx,
      );
      return this.view(auth, updated);
    });
  }

  /** Os links em vigor das unidades em que o administrador tem `admin.users.manage` (sem o token, só o hash existe). */
  async networkList(auth: RequestAuth): Promise<CalendarFeedAdminList> {
    const units = unitsWith(auth.grants, auth.units, 'admin.users.manage');
    return this.db.run(async (tx) => {
      const rows = await tx.calendarFeed.findMany({
        where: { unitId: { in: units }, revokedAt: null, expiresAt: { gt: this.clock.now() } },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      const users = new Map(
        (
          await tx.user.findMany({
            where: { id: { in: [...new Set(rows.map((r) => r.userId))] } },
            select: { id: true, name: true },
          })
        ).map((u) => [u.id, u]),
      );
      return {
        items: rows.map((r) => ({
          ...this.view(auth, r),
          user: { id: r.userId, name: users.get(r.userId)?.name ?? '' },
        })),
      };
    });
  }

  /** O administrador revoga o link de outra pessoa (motivo "admin", na auditoria). */
  async adminRevoke(auth: RequestAuth, client: ClientInfo, id: string): Promise<CalendarFeed> {
    const units = unitsWith(auth.grants, auth.units, 'admin.users.manage');
    return this.db.run(async (tx) => {
      const feed = await tx.calendarFeed.findFirst({ where: { id, revokedAt: null } });
      if (!feed || !units.includes(feed.unitId)) throw new ProblemException('resource.not_found');
      const updated = await tx.calendarFeed.update({
        where: { id: feed.id },
        data: { revokedAt: this.clock.now(), revokedBy: auth.user.id, revokeReason: 'admin' },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'calendar_feed.revoked',
          entityType: 'calendar_feed',
          entityId: feed.id,
          entityLabel: null,
          changes: { unitId: feed.unitId, reason: 'admin' },
        },
        tx,
      );
      return this.view(auth, updated);
    });
  }

  /**
   * O calendário do link (`<token>.ics`), ou `null` (resposta igual para link inexistente, revogado, vencido ou sem
   * acesso). Cada busca conta e guarda a hora; não vira evento de auditoria (os provedores buscam de hora em hora).
   */
  async feed(file: string): Promise<string | null> {
    const token = file.endsWith('.ics') ? file.slice(0, -4) : '';
    if (!CALENDAR_FEED_TOKEN_PATTERN.test(token)) return null;
    const found = await this.lookup.calendarFeedByTokenHash(this.tokens.hash('calendar_feed', token));
    if (!found) return null;
    const now = this.clock.now();
    return this.db.runAs({ tenantId: found.tenantId }, async (tx) => {
      const feed = await tx.calendarFeed.findUnique({ where: { id: found.feedId } });
      if (!feed || feed.revokedAt || feed.expiresAt <= now) return null;
      // M15a: a rede suspensa pela plataforma não serve a agenda pelo link. Sem revogar: volta com a reativação. A rede
      // em encerramento também não (ADR-0034): nada grava dado novo dela, nem a revogação por acesso perdido.
      const tenant = await tx.tenant.findUnique({
        where: { id: found.tenantId },
        select: { status: true, closingStartedAt: true },
      });
      if (tenant?.status !== 'active' || tenant.closingStartedAt !== null) return null;
      const user = await tx.user.findUnique({ where: { id: feed.userId }, select: { status: true } });
      const { grants, units } =
        user?.status === 'active' ? await this.access.load(tx, feed.userId) : { grants: [], units: [] };
      const unit = units.find((u) => u.id === feed.unitId);
      if (!unit || !hasAt(grants, feed.unitId, 'appointments.read')) {
        await tx.calendarFeed.update({ where: { id: feed.id }, data: { revokedAt: now, revokeReason: 'access_lost' } });
        await this.audit.record(
          {
            tenantId: found.tenantId,
            outcome: 'success',
            actorUserId: null,
            unitId: feed.unitId,
            action: 'calendar_feed.revoked',
            entityType: 'calendar_feed',
            entityId: feed.id,
            entityLabel: null,
            changes: { unitId: feed.unitId, reason: 'access_lost' },
          },
          tx,
        );
        return null;
      }
      const settings = await tx.unitScheduleSettings.findUnique({
        where: { tenantId_unitId: { tenantId: found.tenantId, unitId: unit.id } },
        select: { slotMinutes: true },
      });
      const slot = (settings?.slotMinutes ?? 30) * 60_000;
      const appointments = await tx.appointment.findMany({
        where: {
          unitId: unit.id,
          status: { in: [...ACTIVE] },
          startsAt: {
            gte: new Date(now.getTime() - CALENDAR_FEED_PAST_DAYS * DAY),
            lt: new Date(now.getTime() + CALENDAR_FEED_FUTURE_DAYS * DAY),
          },
        },
        select: { id: true, startsAt: true },
        orderBy: { startsAt: 'asc' },
      });
      await tx.calendarFeed.update({
        where: { id: feed.id },
        data: { lastFetchedAt: now, fetchCount: { increment: 1 } },
      });
      const origin = this.env.APP_ORIGIN.replace(/\/$/, '');
      return buildIcs({
        name: `Agenda · ${unit.name}`,
        now,
        events: appointments.map((a) => ({
          uid: `${a.id}@saude-livre`,
          start: a.startsAt,
          end: new Date(a.startsAt.getTime() + slot),
          summary: calendarEventSummary(unit.name),
          location: unit.name,
          description: 'Detalhes no Saúde Livre CRM (é preciso entrar no sistema).',
          url: `${origin}/agendamentos/${a.id}`,
        })),
      });
    });
  }

  // ---------------------------------------------------------------- apoio

  private async ownActive(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<FeedRow> {
    const feed = await tx.calendarFeed.findFirst({ where: { id, userId: auth.user.id, revokedAt: null } });
    if (!feed || feed.expiresAt <= this.clock.now()) throw new ProblemException('resource.not_found');
    return feed;
  }

  private async issue(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    unitId: string,
    previousFeedId: string | null,
  ): Promise<CalendarFeedCreated> {
    const { token, hash } = this.tokens.issue('calendar_feed');
    const expiresAt = new Date(this.clock.now().getTime() + CALENDAR_FEED_VALID_DAYS * DAY);
    const row = await tx.calendarFeed.create({
      data: { tenantId: auth.session.tenantId, userId: auth.user.id, unitId, tokenHash: hash, expiresAt },
    });
    await this.audit.record(
      {
        ...actorOf(auth, client),
        action: previousFeedId ? 'calendar_feed.renewed' : 'calendar_feed.created',
        entityType: 'calendar_feed',
        entityId: row.id,
        entityLabel: null,
        changes: { unitId, expiresAt: expiresAt.toISOString(), ...(previousFeedId ? { previousFeedId } : {}) },
      },
      tx,
    );
    const origin = this.env.APP_ORIGIN.replace(/\/$/, '');
    return { feed: this.view(auth, row), url: `${origin}${CALENDAR_FEED_PATH_PREFIX}${token}.ics` };
  }

  private view(auth: RequestAuth, r: FeedRow): CalendarFeed {
    return {
      id: r.id,
      unitId: r.unitId,
      unitName: auth.units.find((u) => u.id === r.unitId)?.name ?? '',
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      revokedAt: r.revokedAt?.toISOString() ?? null,
      lastFetchedAt: r.lastFetchedAt?.toISOString() ?? null,
      fetchCount: r.fetchCount,
    };
  }
}
