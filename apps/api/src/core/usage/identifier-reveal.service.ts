import { Injectable } from '@nestjs/common';
import { actorOf } from '../audit/actor.js';
import { AuditService } from '../audit/audit.service.js';
import type { RequestAuth } from '../auth/request-auth.js';
import { ClockService } from '../clock/clock.service.js';
import type { ClientInfo } from '../http/client-info.js';
import type { TenantTransactionClient } from '../tenancy/tenant-transaction.js';
import { hourWindowOf, type UsageCheck, UsageService } from './usage.service.js';

/**
 * O limite de documentos completos por pessoa da equipe (M02 2.4.9), um só para "Mostrar completo" na ficha e para o
 * termo impresso (ADR-0065): o papel não é um caminho sem limite para ler CPF.
 */
@Injectable()
export class IdentifierRevealService {
  constructor(
    private readonly usage: UsageService,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  /** Conta `count` documentos. Devolve os segundos até liberar quando não cabe; a recusa já sai auditada. */
  async consume(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    count = 1,
  ): Promise<{ limited: number } | null> {
    const tenantId = auth.session.tenantId;
    const limits = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { identifierRevealsPerHour: true, identifierRevealsPerDay: true },
    });
    for (let i = 0; i < count; i++) {
      const check = await this.usage.consume(tx, { tenantId, userId: auth.user.id }, 'identifier_reveal', [
        { windowHours: 1, max: limits.identifierRevealsPerHour },
        { windowHours: 24, max: limits.identifierRevealsPerDay },
      ]);
      if (!check.allowed) return this.limitReached(tx, auth, client, 'identifier_reveal', check);
    }
    return null;
  }

  /**
   * Limite atingido: a ação é recusada (fora da transação, para a auditoria ficar gravada) e o evento
   * `patient.usage_limit_reached` vai para a auditoria uma vez por janela e tipo.
   */
  async limitReached(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    bucket: string,
    check: Extract<UsageCheck, { allowed: false }>,
  ): Promise<{ limited: number }> {
    const now = this.clock.now();
    const since = check.limit.windowHours === 1 ? hourWindowOf(now) : new Date(now.getTime() - 24 * 3_600_000);
    const already = await tx.auditEvent.findFirst({
      where: {
        action: 'patient.usage_limit_reached',
        actorUserId: auth.user.id,
        occurredAt: { gte: since },
        changes: { path: ['bucket'], equals: bucket },
      },
      select: { id: true },
    });
    if (!already) {
      await this.audit.record(
        {
          ...actorOf(auth, client),
          outcome: 'denied',
          action: 'patient.usage_limit_reached',
          entityType: 'patient',
          entityLabel: null,
          changes: { bucket, limit: check.limit.max, windowHours: check.limit.windowHours },
        },
        tx,
      );
    }
    return { limited: check.retryAfterSeconds };
  }
}
