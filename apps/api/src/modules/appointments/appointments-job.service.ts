import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { addDays, instantOf } from '@sl/contracts';
import { AuditService } from '../../core/audit/audit.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { JobTenantsService } from '../../core/maintenance/job-tenants.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { todayOf } from './appointment-views.js';
import { cancelQueuedMessages, enqueueMessage } from './outbound.js';
import { peopleFacts } from './people.js';
import { releaseOpenItems, releaseReservation, reserveDueItems, setEntitlement } from './reservations.js';

/** De hora em hora: cada passo é idempotente e o efeito é diário (a véspera, o fim do dia, a janela de 7 dias). */
export const APPOINTMENTS_JOB_INTERVAL_MS = 3_600_000;
/** Primeira passada 10 minutos depois de subir (não disputa o banco com a partida, como a conferência do razão). */
export const APPOINTMENTS_JOB_FIRST_RUN_MS = 10 * 60_000;

export interface AppointmentsJobResult {
  tenants: number;
  /** Horários de dias anteriores marcados como falta (sem chegada). */
  noShows: number;
  /** Horários com chegada de dias anteriores fechados como atendidos (doses não aplicadas liberadas). */
  closed: number;
  /** Doses reservadas nesta passada (a 7 dias da data). */
  reserved: number;
  /** Doses em aberto a 7 dias ou menos ainda sem estoque para reservar (alerta da unidade). */
  withoutStock: number;
  /** Reservas em lote que não vale mais na data (validade corrigida), liberadas. */
  invalidated: number;
  /** Confirmações da véspera postas na fila. */
  confirmations: number;
  /** Saldos em que o reservado não bate com as reservas abertas (deve ser zero). */
  divergences: number;
}

/**
 * Job da agenda (M07a, ADR-0018), por rede e no fuso de cada unidade:
 * 1. **Fim do dia** (AG5): o horário de um dia anterior sem chegada vira falta e libera a reserva (o direito volta a
 *    pendente); o que teve chegada é fechado como atendido, e as doses não aplicadas voltam a pendentes.
 * 2. **Reservas** (AG3): a dose em aberto a 7 dias ou menos ganha a reserva pelo FEFO no lote que vale na data; a
 *    reserva num lote que não vale mais na data (validade corrigida) é trocada.
 * 3. **Confirmação da véspera** (AG4): o horário de amanhã ainda agendado ganha a mensagem na fila (sai das 8h às 20h).
 * 4. **Conferência**: o reservado de cada saldo é a soma das reservas abertas (`appointment_reservation_divergences`).
 *
 * Nos testes não agenda (use `runOnce`).
 */
@Injectable()
export class AppointmentsJobService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('AppointmentsJob');
  private timer: NodeJS.Timeout | undefined;
  private first: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly jobTenants: JobTenantsService,
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'NODE_ENV'>,
  ) {}

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test') return;
    const tick = () => void this.runOnce().catch(() => undefined);
    this.first = setTimeout(() => {
      tick();
      this.timer = setInterval(tick, APPOINTMENTS_JOB_INTERVAL_MS);
      this.timer.unref();
    }, APPOINTMENTS_JOB_FIRST_RUN_MS);
    this.first.unref();
  }

  onModuleDestroy(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<AppointmentsJobResult> {
    const result: AppointmentsJobResult = {
      tenants: 0,
      noShows: 0,
      closed: 0,
      reserved: 0,
      withoutStock: 0,
      invalidated: 0,
      confirmations: 0,
      divergences: 0,
    };
    if (this.running) return result;
    this.running = true;
    try {
      for (const tenantId of await this.jobTenants.activeTenantIds()) {
        result.tenants += 1;
        // A lista da rodada envelhece: cada transação confere que a rede continua ativa (a suspensa no meio da rodada
        // não tem agendamento fechado, reserva mexida nem confirmação enviada).
        const whileActive = (fn: (tx: TenantTransactionClient) => Promise<void>) =>
          this.db.runAs({ tenantId, userId: null }, async (tx) =>
            (await this.jobTenants.stillActive(tx, tenantId)) ? fn(tx) : undefined,
          );
        const units = await this.db.runAs({ tenantId, userId: null }, (tx) =>
          tx.unit.findMany({ select: { id: true, timezone: true }, orderBy: { id: 'asc' } }),
        );
        for (const unit of units) {
          await whileActive((tx) => this.closeDays(tx, tenantId, unit, result));
          await whileActive((tx) => this.reservations(tx, tenantId, unit, result));
          await whileActive((tx) => this.confirmations(tx, tenantId, unit, result));
        }
        await whileActive(async (tx) => {
          const rows = await tx.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM appointment_reservation_divergences()`;
          const n = rows[0]?.n ?? 0;
          result.divergences += n;
          if (n > 0) this.logger.warn({ tenantId, balances: n }, 'Reservado divergente das reservas da agenda');
        });
      }
      return result;
    } catch (error) {
      this.logger.warn({ err: (error as Error).name }, 'Falha no job da agenda');
      throw error;
    } finally {
      this.running = false;
    }
  }

  private async closeDays(
    tx: TenantTransactionClient,
    tenantId: string,
    unit: { id: string; timezone: string },
    result: AppointmentsJobResult,
  ): Promise<void> {
    const now = this.clock.now();
    const dayStart = instantOf(todayOf(unit.timezone, now), '00:00', unit.timezone);
    const past = await tx.$queryRaw<{ id: string; status: string }[]>`
      SELECT id, status FROM appointments
       WHERE unit_id = ${unit.id}::uuid AND status IN ('scheduled', 'confirmed', 'arrived', 'in_service') AND starts_at < ${dayStart}
       ORDER BY starts_at, id
       FOR UPDATE SKIP LOCKED`;
    for (const a of past) {
      // A pessoa veio (aguardando ou em atendimento, M07c): o dia fecha como atendido e as doses não aplicadas voltam.
      if (a.status === 'arrived' || a.status === 'in_service') {
        await releaseOpenItems(tx, a.id, 'not_applied', null, now);
        await tx.appointment.update({
          where: { id: a.id },
          data: { status: 'completed', completedAt: now, updatedAt: now, version: { increment: 1 } },
        });
        result.closed += 1;
        continue;
      }
      const released = await releaseOpenItems(tx, a.id, 'no_show', null, now);
      await tx.appointment.update({
        where: { id: a.id },
        data: { status: 'no_show', noShowAt: now, noShowBy: null, updatedAt: now, version: { increment: 1 } },
      });
      await cancelQueuedMessages(tx, { tenantId, appointmentId: a.id, code: 'no_show', now });
      await this.audit.record(
        {
          tenantId,
          action: 'appointment.no_show',
          outcome: 'success',
          actorUserId: null,
          unitId: unit.id,
          entityType: 'appointment',
          entityId: a.id,
          changes: { releasedDoses: released, byJob: true },
        },
        tx,
      );
      result.noShows += 1;
    }
  }

  private async reservations(
    tx: TenantTransactionClient,
    tenantId: string,
    unit: { id: string; timezone: string },
    result: AppointmentsJobResult,
  ): Promise<void> {
    const now = this.clock.now();
    // Reserva aberta num lote que não vale mais na data (a validade do lote foi corrigida para antes).
    const invalid = await tx.$queryRaw<{ itemId: string; entitlementId: string | null }[]>`
      SELECT r.item_id AS "itemId", i.entitlement_id AS "entitlementId"
        FROM appointment_reservations r
        JOIN appointment_items i ON i.tenant_id = r.tenant_id AND i.id = r.item_id
        JOIN appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
        JOIN stock_lots l ON l.tenant_id = r.tenant_id AND l.id = r.lot_id
       WHERE a.unit_id = ${unit.id}::uuid AND r.ended_at IS NULL AND a.status IN ('scheduled', 'confirmed', 'arrived', 'in_service')
         AND l.expires_on < (a.starts_at AT TIME ZONE ${unit.timezone})::date
       ORDER BY r.lot_id, r.id`;
    for (const r of invalid) {
      await releaseReservation(tx, r.itemId, 'invalid_date', null, now);
      if (r.entitlementId) await setEntitlement(tx, r.entitlementId, 'scheduled');
      result.invalidated += 1;
    }
    const due = await reserveDueItems(tx, {
      tenantId,
      unitId: unit.id,
      timezone: unit.timezone,
      now,
      recordedBy: null,
    });
    result.reserved += due.reserved;
    result.withoutStock += due.withoutStock;
  }

  private async confirmations(
    tx: TenantTransactionClient,
    tenantId: string,
    unit: { id: string; timezone: string },
    result: AppointmentsJobResult,
  ): Promise<void> {
    const now = this.clock.now();
    const tomorrow = addDays(todayOf(unit.timezone, now), 1);
    const rows = await tx.appointment.findMany({
      where: {
        unitId: unit.id,
        status: 'scheduled',
        startsAt: {
          gte: instantOf(tomorrow, '00:00', unit.timezone),
          lt: instantOf(addDays(tomorrow, 1), '00:00', unit.timezone),
        },
        messages: { none: { template: 'appointment_confirmation' } },
      },
      select: { id: true, unitId: true, patientId: true, startsAt: true },
    });
    const people = await peopleFacts(
      tx,
      rows.map((r) => r.patientId),
      todayOf(unit.timezone, now),
    );
    for (const a of rows) {
      const id = await enqueueMessage(tx, {
        tenantId,
        appointment: a,
        template: 'appointment_confirmation',
        recipientPersonId: people.get(a.patientId)?.contact?.person.id ?? a.patientId,
        timezone: unit.timezone,
        now,
        createdBy: null,
      });
      if (id) result.confirmations += 1;
    }
  }
}
