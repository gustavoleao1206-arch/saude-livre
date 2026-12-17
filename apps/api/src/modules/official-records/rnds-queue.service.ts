import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { OFFICIAL_RECORD_REVIEW_CODES, type AuditAction } from '@sl/contracts';
import { AuditService } from '../../core/audit/audit.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { JobTenantsService } from '../../core/maintenance/job-tenants.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { RNDS_PROVIDER, type RndsProvider, type RndsSubmission } from './rnds-provider.js';

const INTERVAL_MS = 30_000;
const BATCH = 20;
/** Envio esquecido em `processing` (API caiu no meio) volta para a fila depois disto. */
const STALE_MINUTES = 10;
/** Espera antes de tentar de novo um erro passageiro: 1, 5, 15 e 60 minutos; depois, erro para reprocessar. */
const BACKOFF_MINUTES = [1, 5, 15, 60];

export interface RndsQueueResult {
  tenants: number;
  confirmed: number;
  failed: number;
  postponed: number;
}

type Claimed = RndsSubmission & { readonly tenantId: string; readonly unitId: string };

/**
 * Processa a fila do envio à RNDS (M09 C-27b, ADR-0013) a cada 30 s, por rede: reserva até 20 envios (`processing`),
 * transmite fora da transação e grava o retorno (`confirmed` com o identificador, `error` com o código e a mensagem, ou
 * de volta à fila num erro passageiro), com auditoria sem ator. O cancelamento só sai depois do registro confirmado.
 * Desligada nos testes (chamam `runOnce`) e com o transmissor `disabled`.
 */
@Injectable()
export class RndsQueueService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('RndsQueue');
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly jobTenants: JobTenantsService,
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    @Inject(RNDS_PROVIDER) private readonly provider: RndsProvider,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'NODE_ENV'>,
  ) {}

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test' || this.provider.name === 'disabled') return;
    this.timer = setInterval(() => void this.runOnce().catch(() => undefined), INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<RndsQueueResult> {
    const result: RndsQueueResult = { tenants: 0, confirmed: 0, failed: 0, postponed: 0 };
    if (this.provider.name === 'disabled' || this.running) return result;
    this.running = true;
    try {
      for (const tenantId of await this.jobTenants.activeTenantIds()) {
        result.tenants += 1;
        for (const item of await this.claim(tenantId)) await this.process(item, result);
      }
      return result;
    } catch (error) {
      this.logger.error({ err: error }, 'Falha ao processar a fila de envio à RNDS');
      throw error;
    } finally {
      this.running = false;
    }
  }

  private claim(tenantId: string): Promise<Claimed[]> {
    return this.db.runAs({ tenantId, userId: null }, async (tx) => {
      // A lista da rodada envelhece: a rede suspensa no meio dela não reserva envio nenhum.
      if (!(await this.jobTenants.stillActive(tx, tenantId))) return [];
      const now = this.clock.now();
      await tx.$executeRaw`
        UPDATE rnds_outbox SET status = 'pending', processing_started_at = NULL, updated_at = ${now},
          last_error_code = 'RNDS-CONFERIR', last_error_message = 'Processamento interrompido. Consulte o registro de origem.'
         WHERE status = 'processing' AND processing_started_at < ${new Date(now.getTime() - STALE_MINUTES * 60_000)}`;
      // O cancelamento espera o registro confirmado (o identificador vai junto).
      return tx.$queryRaw<Claimed[]>`
        WITH picked AS (
          SELECT o.id FROM rnds_outbox o
           WHERE o.status = 'pending' AND o.next_attempt_at <= ${now}
             AND (o.environment IS NULL OR o.environment = ${this.provider.environment ?? null})
             AND (o.kind = 'register' OR EXISTS (
               SELECT 1 FROM rnds_outbox r
                WHERE r.tenant_id = o.tenant_id AND r.application_id = o.application_id
                  AND r.kind = 'register' AND r.status = 'confirmed' AND r.environment = ${this.provider.environment ?? null}))
           ORDER BY o.created_at, o.id
           LIMIT ${BATCH}
           FOR UPDATE OF o SKIP LOCKED
        )
        UPDATE rnds_outbox d
           SET status = 'processing', environment = ${this.provider.environment ?? null}, attempts = d.attempts + 1, processing_started_at = ${now}, updated_at = ${now}
          FROM picked, vaccine_applications a, stock_lots l
         WHERE d.id = picked.id AND a.tenant_id = d.tenant_id AND a.id = d.application_id
           AND l.tenant_id = a.tenant_id AND l.id = a.lot_id
        RETURNING d.tenant_id AS "tenantId", d.id AS "outboxId", d.kind AS "kind", d.application_id AS "applicationId",
                  coalesce(d.last_error_code = ANY(${OFFICIAL_RECORD_REVIEW_CODES}::text[]),false) AS "reconcileOnly",
                  d.unit_id AS "unitId", l.lot_number AS "lotNumber", d.attempts AS "attempt",
                  (SELECT r.external_id FROM rnds_outbox r
                    WHERE r.tenant_id = d.tenant_id AND r.application_id = d.application_id AND r.kind = 'register')
                    AS "registeredId"`;
    });
  }

  private async process(item: Claimed, result: RndsQueueResult): Promise<void> {
    // Rede suspensa depois da reserva: nada vai ao Ministério, e a reserva é desfeita (sem contar a tentativa); o
    // envio volta à fila quando a rede for reativada.
    const active = await this.db.runAs({ tenantId: item.tenantId, userId: null }, async (tx) => {
      if (await this.jobTenants.stillActive(tx, item.tenantId)) {
        return !!(await tx.rndsOutbox.findFirst({
          where: { id: item.outboxId, status: 'processing', attempts: item.attempt },
          select: { id: true },
        }));
      }
      await tx.$executeRaw`
        UPDATE rnds_outbox
           SET status = 'pending', attempts = greatest(attempts - 1, 0), processing_started_at = NULL,
               updated_at = ${this.clock.now()}
         WHERE id = ${item.outboxId}::uuid AND status = 'processing' AND attempts = ${item.attempt}`;
      return false;
    });
    if (!active) return;
    const review = {
      ok: false,
      retryable: false,
      code: 'RNDS-CONFERIR',
      message: 'Retorno incerto. Confira o registro de origem antes de reenviar.',
    } as const;
    const response =
      item.reconcileOnly && this.provider.name !== 'fhir'
        ? review
        : await this.provider.submit(item).catch(() => review);
    // Uma consulta sem autenticação ou sem resposta não converte a pendência em uma nova criação.
    const outcome = item.reconcileOnly && !response.ok && response.code !== 'RNDS-CONFERIR' ? review : response;
    await this.db.runAs({ tenantId: item.tenantId, userId: null }, async (tx) => {
      const now = this.clock.now();
      const [claim] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM rnds_outbox WHERE id = ${item.outboxId}::uuid AND status = 'processing'
          AND attempts = ${item.attempt} FOR UPDATE`;
      if (!claim) return;
      if (outcome.ok) {
        await tx.rndsOutbox.update({
          where: { id: item.outboxId },
          data: {
            status: 'confirmed',
            environment: outcome.environment,
            externalId: outcome.externalId,
            confirmedAt: now,
            lastErrorCode: null,
            lastErrorMessage: null,
            processingStartedAt: null,
            updatedAt: now,
          },
        });
        await this.record(
          item,
          'application.official_record_confirmed',
          {
            kind: item.kind,
            environment: outcome.environment,
            attempts: item.attempt,
          },
          tx,
        );
        result.confirmed += 1;
        return;
      }
      const retry = outcome.retryable && item.attempt <= BACKOFF_MINUTES.length;
      if (retry) {
        const wait = BACKOFF_MINUTES[item.attempt - 1] ?? 60;
        await tx.rndsOutbox.update({
          where: { id: item.outboxId },
          data: {
            status: 'pending',
            lastErrorCode: outcome.code,
            lastErrorMessage: outcome.message,
            nextAttemptAt: new Date(now.getTime() + wait * 60_000),
            processingStartedAt: null,
            updatedAt: now,
          },
        });
        result.postponed += 1;
        return;
      }
      await tx.rndsOutbox.update({
        where: { id: item.outboxId },
        data: {
          status: 'error',
          lastErrorCode: outcome.code,
          lastErrorMessage: outcome.message,
          processingStartedAt: null,
          updatedAt: now,
        },
      });
      await this.record(
        item,
        'application.official_record_failed',
        {
          kind: item.kind,
          errorCode: outcome.code,
          attempts: item.attempt,
        },
        tx,
      );
      result.failed += 1;
    });
  }

  private record(
    item: Claimed,
    action: AuditAction,
    changes: Record<string, unknown>,
    tx: Parameters<Parameters<TenantDb['runAs']>[1]>[0],
  ) {
    return this.audit.record(
      {
        tenantId: item.tenantId,
        unitId: item.unitId,
        action,
        outcome: action === 'application.official_record_confirmed' ? 'success' : 'failure',
        actorUserId: null,
        entityType: 'vaccine_application',
        entityId: item.applicationId,
        changes,
      },
      tx,
    );
  }
}
