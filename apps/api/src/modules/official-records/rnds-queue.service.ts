import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { OFFICIAL_RECORD_REVIEW_CODES, type AuditAction } from '@sl/contracts';
import { AuditService } from '../../core/audit/audit.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { PiiCipher } from '../../core/crypto/pii.js';
import { JobTenantsService } from '../../core/maintenance/job-tenants.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { RiaAssembler, type RiaLoaded } from './ria-assembler.js';
import { riaContent } from './ria-bundle.js';
import { MISSING_ISSUES, RNDS_DUPLICATE_CODE, RNDS_EXHAUSTED_CODE, rndsIssue } from './rnds-errors.js';
import { RNDS_PROVIDER, type RndsKind, type RndsProvider, type RndsResult, type RndsSession } from './rnds-provider.js';

const INTERVAL_MS = 30_000;
/** Envios de cada unidade por rodada. */
const BATCH = 20;
/** Envio esquecido em `processing` (API caiu no meio) volta para a fila, só para consulta, depois disto. */
const STALE_MINUTES = 10;
/** Espera depois de cada falha passageira seguida, em minutos; `Retry-After` maior prevalece. */
const BACKOFF_MINUTES = [1, 5, 15, 60, 120, 240, 480, 1440];
/** A RNDS precisa dizer duas vezes, com este intervalo, que o registro não existe, antes de um novo envio. */
const ABSENCE_MINUTES = 10;
/** Recusas conferidas por unidade e por rodada, para retomar as que tiveram o cadastro corrigido. */
const REVALIDATE_BATCH = 20;

export interface RndsQueueResult {
  tenants: number;
  confirmed: number;
  failed: number;
  postponed: number;
}

interface Claimed {
  readonly tenantId: string;
  readonly unitId: string;
  readonly outboxId: string;
  readonly kind: RndsKind;
  readonly applicationId: string;
  readonly attempt: number;
  readonly failures: number;
  readonly absentAt: Date | null;
  readonly lastErrorCode: string | null;
  readonly reconcileOnly: boolean;
  readonly registeredId: string | null;
}

/** O que a transação de fechamento grava na linha da fila, além da situação. */
type Settled = 'confirmed' | 'failed' | 'postponed' | 'withdrawn' | 'channel' | 'lost';

/**
 * A fila do envio à RNDS (ADR-0013 e ADR-0066), a cada 30 s, por rede e por unidade: abre a unidade (credencial e token)
 * antes de reservar qualquer dose, transmite fora da transação e grava o retorno. Regras que não mudam:
 * - o resultado incerto só é consultado, nunca reenviado, até a RNDS dizer duas vezes que o registro não existe;
 * - a recusa espera a correção e volta sozinha quando o conteúdo do registro muda;
 * - a exclusão e a retificação só saem com a decisão de uma pessoa;
 * - nada aqui toca em estoque, pacote, cobrança ou nota.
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
    private readonly pii: PiiCipher,
    private readonly assembler: RiaAssembler,
    @Inject(RNDS_PROVIDER) private readonly provider: RndsProvider,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'NODE_ENV' | 'RNDS_RETRY_LIMIT'>,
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
        for (const unitId of await this.prepare(tenantId)) await this.runUnit(tenantId, unitId, result);
      }
      return result;
    } catch (error) {
      this.logger.error({ err: error }, 'Falha ao processar a fila de envio à RNDS');
      throw error;
    } finally {
      this.running = false;
    }
  }

  private async runUnit(tenantId: string, unitId: string, result: RndsQueueResult): Promise<void> {
    await this.revalidate(tenantId, unitId);
    if (!(await this.hasDue(tenantId, unitId))) return;
    const session = await this.provider.open(tenantId, unitId).catch((error: unknown) => {
      // O texto do erro não vai para o log: pode citar o certificado.
      this.logger.warn({ unitId, name: error instanceof Error ? error.name : 'erro' }, 'Unidade sem acesso à RNDS');
      return null;
    });
    if (!session) return;
    for (let i = 0; i < BATCH; i += 1) {
      const item = await this.claim(tenantId, unitId);
      if (!item) return;
      const settled = await this.process(item, session);
      if (settled === 'confirmed' || settled === 'failed' || settled === 'postponed') result[settled] += 1;
      // Sem acesso, nenhuma outra dose da unidade passaria: para e espera.
      if (settled === 'channel') return;
    }
  }

  // ---------------------------------------------------------------- reserva

  /** Devolve à fila, só para consulta, o que ficou preso; lista as unidades com envio aberto. */
  private prepare(tenantId: string): Promise<string[]> {
    return this.db.runAs({ tenantId, userId: null }, async (tx) => {
      // A lista da rodada envelhece: a rede suspensa no meio dela não reserva envio nenhum.
      if (!(await this.jobTenants.stillActive(tx, tenantId))) return [];
      const now = this.clock.now();
      await tx.$executeRaw`
        UPDATE rnds_outbox SET status = 'pending', processing_started_at = NULL, updated_at = ${now},
          next_attempt_at = ${now}, absent_at = NULL,
          last_error_code = 'RNDS-CONFERIR', last_error_message = ${rndsIssue('RNDS-CONFERIR').message}
         WHERE status = 'processing' AND processing_started_at < ${new Date(now.getTime() - STALE_MINUTES * 60_000)}`;
      const rows = await tx.$queryRaw<{ unit_id: string }[]>`
        SELECT DISTINCT unit_id FROM rnds_outbox
         WHERE status IN ('pending', 'error') AND (environment IS NULL OR environment = ${this.provider.environment})
         ORDER BY unit_id`;
      return rows.map((r) => r.unit_id);
    });
  }

  /**
   * O que pode sair agora. O registro anterior ao início do envio da unidade fica separado, a não ser que uma pessoa o
   * libere; a exclusão espera a decisão e a retificação em curso; a retificação espera o registro aceito.
   */
  private readonly dueSql = (tx: TenantTransactionClient, unitId: string) => {
    const now = this.clock.now();
    const environment = this.provider.environment;
    const gated = this.provider.name === 'fhir';
    return tx.$queryRaw<{ id: string }[]>`
      SELECT o.id FROM rnds_outbox o
        JOIN vaccine_applications a ON a.tenant_id = o.tenant_id AND a.id = o.application_id
        LEFT JOIN rnds_outbox r ON r.tenant_id = o.tenant_id AND r.application_id = o.application_id AND r.kind = 'register'
        LEFT JOIN rnds_unit_settings s ON s.tenant_id = o.tenant_id AND s.unit_id = o.unit_id AND s.environment = ${environment}
       WHERE o.unit_id = ${unitId}::uuid AND o.status = 'pending' AND o.next_attempt_at <= ${now}
         AND (o.environment IS NULL OR o.environment = ${environment})
         AND CASE o.kind
           WHEN 'register' THEN NOT ${gated} OR o.decision IS NOT DISTINCT FROM 'release'
             OR coalesce(o.last_error_code = ANY(${OFFICIAL_RECORD_REVIEW_CODES}::text[]), false)
             OR coalesce(a.applied_at >= s.sends_from, false)
           WHEN 'replace' THEN r.status = 'confirmed' AND r.environment = ${environment}
           ELSE o.decision = 'exclude' AND r.status = 'confirmed' AND r.environment = ${environment}
             AND NOT EXISTS (SELECT 1 FROM rnds_outbox p
                              WHERE p.tenant_id = o.tenant_id AND p.application_id = o.application_id
                                AND p.kind = 'replace' AND p.status IN ('pending', 'processing'))
         END
       ORDER BY o.created_at, o.id
       LIMIT 1
       FOR UPDATE OF o SKIP LOCKED`;
  };

  private hasDue(tenantId: string, unitId: string): Promise<boolean> {
    return this.db.runAs({ tenantId, userId: null }, async (tx) => (await this.dueSql(tx, unitId)).length > 0);
  }

  private claim(tenantId: string, unitId: string): Promise<Claimed | null> {
    return this.db.runAs({ tenantId, userId: null }, async (tx) => {
      // Rede suspensa no meio da rodada: nada mais vai ao Ministério.
      if (!(await this.jobTenants.stillActive(tx, tenantId))) return null;
      const [picked] = await this.dueSql(tx, unitId);
      if (!picked) return null;
      const now = this.clock.now();
      const [row] = await tx.$queryRaw<Claimed[]>`
        UPDATE rnds_outbox d
           SET status = 'processing', environment = ${this.provider.environment}, attempts = d.attempts + 1,
               processing_started_at = ${now}, updated_at = ${now}
         WHERE d.id = ${picked.id}::uuid
        RETURNING d.tenant_id AS "tenantId", d.unit_id AS "unitId", d.id AS "outboxId", d.kind AS "kind",
                  d.application_id AS "applicationId", d.attempts AS "attempt", d.failures AS "failures",
                  d.absent_at AS "absentAt", d.last_error_code AS "lastErrorCode",
                  coalesce(d.last_error_code = ANY(${OFFICIAL_RECORD_REVIEW_CODES}::text[]), false) AS "reconcileOnly",
                  (SELECT x.external_id FROM rnds_outbox x
                    WHERE x.tenant_id = d.tenant_id AND x.application_id = d.application_id AND x.status = 'confirmed'
                      AND x.kind = ANY(CASE d.kind WHEN 'cancel' THEN ARRAY['register', 'replace'] ELSE ARRAY['register'] END)
                    ORDER BY (x.kind = 'replace') DESC LIMIT 1) AS "registeredId"`;
      return row ?? null;
    });
  }

  // ---------------------------------------------------------------- envio

  private async process(item: Claimed, session: RndsSession): Promise<Settled> {
    let record: RiaLoaded;
    try {
      record = await this.assembler.load({ tenantId: item.tenantId, applicationId: item.applicationId });
    } catch {
      // Nada saiu: ou é a mesma dúvida de antes, ou é uma falha passageira do próprio CRM.
      return this.settle(item, null, {
        ok: false,
        outcome: item.reconcileOnly ? 'uncertain' : 'transient',
        code: item.reconcileOnly ? 'RNDS-CONFERIR' : 'RNDS-FALHA',
      });
    }
    // Estornada enquanto esperava a vez: o registro não sai.
    if (item.kind !== 'cancel' && record.reversed && !item.reconcileOnly) return this.withdraw(item);
    if (!(await this.keep(item))) return 'lost';
    const outcome = await session
      .submit({
        tenantId: item.tenantId,
        unitId: item.unitId,
        outboxId: item.outboxId,
        kind: item.kind,
        applicationId: item.applicationId,
        record,
        attempt: item.attempt,
        reconcileOnly: item.reconcileOnly,
        registeredId: item.registeredId,
      })
      .catch((): RndsResult => ({ ok: false, outcome: 'uncertain', code: 'RNDS-CONFERIR' }));
    return this.settle(item, record, outcome);
  }

  /**
   * A última conferência antes de transmitir. Rede suspensa depois da reserva: nada vai ao Ministério, a reserva é
   * desfeita sem contar a tentativa, e o envio volta à fila quando a rede for reativada.
   */
  private keep(item: Claimed): Promise<boolean> {
    return this.db.runAs({ tenantId: item.tenantId, userId: null }, async (tx) => {
      if ((await this.lock(tx, item)).length === 0) return false;
      if (await this.jobTenants.stillActive(tx, item.tenantId)) return true;
      await tx.rndsOutbox.update({
        where: { id: item.outboxId },
        data: {
          status: 'pending',
          attempts: item.attempt - 1,
          processingStartedAt: null,
          updatedAt: this.clock.now(),
        },
      });
      return false;
    });
  }

  private lock(tx: TenantTransactionClient, item: Claimed): Promise<{ id: string }[]> {
    return tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM rnds_outbox WHERE id = ${item.outboxId}::uuid AND status = 'processing'
        AND attempts = ${item.attempt} FOR UPDATE`;
  }

  /** Grava o retorno. A linha que outro processo retomou (reserva vencida) não é tocada. */
  private settle(item: Claimed, record: RiaLoaded | null, given: RndsResult): Promise<Settled> {
    return this.db.runAs({ tenantId: item.tenantId, userId: null }, async (tx) => {
      if ((await this.lock(tx, item)).length === 0) return 'lost';
      const now = this.clock.now();
      let outcome = given;
      if (outcome.ok && item.kind !== 'cancel') {
        // O mesmo identificador em duas aplicações nunca é uma prova.
        const other = await tx.rndsVersion.findFirst({
          where: { environment: outcome.environment, externalId: outcome.externalId },
          select: { id: true },
        });
        if (other) outcome = { ok: false, outcome: 'rejected', code: RNDS_DUPLICATE_CODE };
      }
      if (outcome.ok) return this.confirm(tx, item, record, outcome, now);

      // Estornada, e a RNDS diz que ela nunca chegou lá: não há mais o que enviar nem o que excluir.
      if (outcome.outcome === 'absent' && item.kind !== 'cancel' && record?.reversed)
        return this.withdrawIn(tx, item, now);

      const hash = record ? this.assembler.hashOf(riaContent(record)) : undefined;
      const base = { processingStartedAt: null, updatedAt: now, checkedAt: now };
      const wait = (failures: number, retryAfterMs: number | null | undefined): Date => {
        const step = BACKOFF_MINUTES[Math.min(failures, BACKOFF_MINUTES.length) - 1]! * 60_000;
        return new Date(now.getTime() + Math.max(step, retryAfterMs ?? 0));
      };
      // Consultas, conferência local e perda de acesso não são tentativas de envio.
      const attempts =
        item.reconcileOnly || outcome.local || outcome.outcome === 'channel' ? item.attempt - 1 : item.attempt;
      const failures = item.failures + 1;
      const event = { code: outcome.code, httpStatus: outcome.httpStatus ?? null, detail: outcome.official ?? null };

      const postpone = async (
        code: string,
        at: Date,
        extra: Record<string, unknown>,
        kind: string,
      ): Promise<Settled> => {
        await tx.rndsOutbox.update({
          where: { id: item.outboxId },
          data: {
            ...base,
            status: 'pending',
            attempts,
            lastErrorCode: code,
            lastErrorMessage: rndsIssue(code).message,
            nextAttemptAt: at,
            ...extra,
          },
        });
        await this.event(tx, item, kind, { ...event, code, nextAttemptAt: at });
        return 'postponed';
      };
      const fail = async (code: string, message: string): Promise<Settled> => {
        await tx.rndsOutbox.update({
          where: { id: item.outboxId },
          data: {
            ...base,
            status: 'error',
            attempts,
            lastErrorCode: code,
            lastErrorMessage: message,
            ...(hash ? { contentHash: hash } : {}),
          },
        });
        await this.event(tx, item, 'rejected', { ...event, code });
        await this.record(tx, item, 'application.official_record_failed', {
          kind: item.kind,
          errorCode: code,
          attempts,
        });
        return 'failed';
      };

      switch (outcome.outcome) {
        case 'channel': {
          // A dúvida que já existia continua: só a consulta a resolve.
          const code = item.reconcileOnly ? item.lastErrorCode! : outcome.code;
          await postpone(code, item.reconcileOnly ? wait(1, null) : now, {}, 'blocked');
          return 'channel';
        }
        case 'transient':
          return failures >= this.env.RNDS_RETRY_LIMIT
            ? fail(RNDS_EXHAUSTED_CODE, rndsIssue(RNDS_EXHAUSTED_CODE).message)
            : postpone(outcome.code, wait(failures, outcome.retryAfterMs), { failures }, 'postponed');
        case 'uncertain':
          return postpone(
            item.lastErrorCode === RNDS_DUPLICATE_CODE ? RNDS_DUPLICATE_CODE : 'RNDS-CONFERIR',
            wait(failures, outcome.retryAfterMs),
            { failures, absentAt: null },
            'uncertain',
          );
        case 'absent': {
          if (item.lastErrorCode === RNDS_DUPLICATE_CODE)
            return fail(RNDS_DUPLICATE_CODE, rndsIssue(RNDS_DUPLICATE_CODE).message);
          const since = item.absentAt;
          const proven = since !== null && now.getTime() - since.getTime() >= ABSENCE_MINUTES * 60_000;
          return proven
            ? postpone('RNDS-NAO-LOCALIZADO', now, { failures: 0, absentAt: null }, 'postponed')
            : postpone(
                'RNDS-CONFERIR',
                new Date((since ?? now).getTime() + ABSENCE_MINUTES * 60_000),
                { absentAt: since ?? now },
                'uncertain',
              );
        }
        case 'rejected': {
          const message = outcome.missing?.length
            ? outcome.missing.map((m) => MISSING_ISSUES[m].message).join(' ')
            : rndsIssue(outcome.code).message;
          return fail(outcome.code, message);
        }
      }
    });
  }

  private async confirm(
    tx: TenantTransactionClient,
    item: Claimed,
    record: RiaLoaded | null,
    outcome: Extract<RndsResult, { ok: true }>,
    now: Date,
  ): Promise<Settled> {
    await tx.rndsOutbox.update({
      where: { id: item.outboxId },
      data: {
        status: 'confirmed',
        environment: outcome.environment,
        externalId: outcome.externalId,
        confirmedAt: now,
        attempts: item.reconcileOnly ? item.attempt - 1 : item.attempt,
        failures: 0,
        absentAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        processingStartedAt: null,
        updatedAt: now,
      },
    });
    if (item.kind !== 'cancel' && record) {
      // A versão aceita, cifrada: o que foi dito à RNDS, para a retificação e para a conferência.
      const document = JSON.stringify({
        applicationId: item.applicationId,
        content: riaContent(record),
        bundle: outcome.document,
      });
      await tx.rndsVersion.create({
        data: {
          tenantId: item.tenantId,
          applicationId: item.applicationId,
          outboxId: item.outboxId,
          number: item.kind === 'replace' ? 2 : 1,
          environment: outcome.environment,
          externalId: outcome.externalId,
          replacesExternalId: item.kind === 'replace' ? item.registeredId : null,
          documentSealed: this.pii.sealNote(
            { tenantId: item.tenantId, patientId: record.patientId },
            'application_note',
            document,
          ),
          confirmedAt: now,
        },
      });
    }
    await this.event(tx, item, 'confirmed', { externalId: outcome.externalId });
    await this.record(tx, item, 'application.official_record_confirmed', {
      kind: item.kind,
      environment: outcome.environment,
      attempts: item.reconcileOnly ? item.attempt - 1 : item.attempt,
    });
    return 'confirmed';
  }

  private withdraw(item: Claimed): Promise<Settled> {
    return this.db.runAs({ tenantId: item.tenantId, userId: null }, async (tx) =>
      (await this.lock(tx, item)).length === 0 ? 'lost' : this.withdrawIn(tx, item, this.clock.now()),
    );
  }

  /** A aplicação foi estornada e nada chegou à RNDS: o registro (e a exclusão que o esperava) deixam de existir. */
  private async withdrawIn(tx: TenantTransactionClient, item: Claimed, now: Date): Promise<Settled> {
    const clean = { processingStartedAt: null, updatedAt: now, lastErrorCode: null, lastErrorMessage: null };
    await tx.rndsOutbox.update({
      where: { id: item.outboxId },
      data: { ...clean, status: 'pending', attempts: item.attempt - 1, absentAt: null },
    });
    await tx.rndsOutbox.update({ where: { id: item.outboxId }, data: { status: 'skipped' } });
    if (item.kind === 'register')
      await tx.rndsOutbox.updateMany({
        where: { applicationId: item.applicationId, kind: 'cancel', status: { in: ['pending', 'error'] } },
        data: { ...clean, status: 'skipped' },
      });
    return 'withdrawn';
  }

  // ---------------------------------------------------------------- correção do cadastro

  /**
   * A recusa volta à fila sozinha quando o que o registro diz muda (o cadastro foi corrigido). Compara a impressão digital
   * do conteúdo; a primeira conferência de uma linha antiga só guarda a referência, sem reenviar nada.
   */
  private revalidate(tenantId: string, unitId: string): Promise<void> {
    return this.db.runAs({ tenantId, userId: null }, async (tx) => {
      const now = this.clock.now();
      const rows = await tx.$queryRaw<
        { id: string; application_id: string; kind: RndsKind; content_hash: Uint8Array | null }[]
      >`
        SELECT id, application_id, kind, content_hash FROM rnds_outbox
         WHERE unit_id = ${unitId}::uuid AND status = 'error' AND kind IN ('register', 'replace')
           AND (environment IS NULL OR environment = ${this.provider.environment})
           AND NOT (last_error_code = ANY(${[...OFFICIAL_RECORD_REVIEW_CODES, RNDS_EXHAUSTED_CODE]}::text[]))
         ORDER BY checked_at NULLS FIRST, id
         LIMIT ${REVALIDATE_BATCH}
         FOR UPDATE SKIP LOCKED`;
      for (const row of rows) {
        const loaded = await this.assembler.read(tx, { tenantId, applicationId: row.application_id }).catch(() => null);
        if (!loaded) continue;
        const hash = this.assembler.hashOf(riaContent(loaded));
        const changed = row.content_hash !== null && !Buffer.from(row.content_hash).equals(Buffer.from(hash));
        await tx.rndsOutbox.update({
          where: { id: row.id },
          data: changed
            ? { status: 'pending', nextAttemptAt: now, updatedAt: now, checkedAt: now, contentHash: hash, failures: 0 }
            : { checkedAt: now, contentHash: hash },
        });
        if (changed) {
          const item = { tenantId, outboxId: row.id, applicationId: row.application_id };
          await this.event(tx, item, 'resumed', { code: 'CADASTRO' });
        }
      }
    });
  }

  // ---------------------------------------------------------------- histórico e auditoria

  private async event(
    tx: TenantTransactionClient,
    item: Pick<Claimed, 'tenantId' | 'outboxId' | 'applicationId'>,
    kind: string,
    data: {
      code?: string | null;
      httpStatus?: number | null;
      externalId?: string | null;
      nextAttemptAt?: Date | null;
      detail?: string | null;
    },
  ): Promise<void> {
    await tx.rndsEvent.create({
      data: {
        tenantId: item.tenantId,
        applicationId: item.applicationId,
        outboxId: item.outboxId,
        kind,
        occurredAt: this.clock.now(),
        environment: this.provider.environment,
        // Os códigos oficiais vão junto do motivo (`RNDS-PACIENTE:ERR895`): o suporte precisa deles.
        code: data.code ? [data.code, data.detail].filter(Boolean).join(':').slice(0, 60) : null,
        httpStatus: data.httpStatus ?? null,
        externalId: data.externalId ?? null,
        nextAttemptAt: data.nextAttemptAt ?? null,
      },
    });
  }

  private record(
    tx: TenantTransactionClient,
    item: Claimed,
    action: AuditAction,
    changes: Record<string, unknown>,
  ): Promise<void> {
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
