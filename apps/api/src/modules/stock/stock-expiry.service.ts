import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AuditService } from '../../core/audit/audit.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { JobTenantsService } from '../../core/maintenance/job-tenants.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { releaseForBlock, reReserve } from '../appointments/reservations.js';
import { postStock } from './stock-ledger.js';
import { recordAffectedItems } from './stock-ops.service.js';

/** Intervalo da rotina (1 hora): o vencimento vira à meia-noite de cada fuso. */
export const EXPIRY_INTERVAL_MS = 3_600_000;
/** Primeira passada 15 minutos depois de subir (como a conferência do livro-razão: não disputa a partida). */
export const EXPIRY_FIRST_RUN_MS = 15 * 60_000;

const EXPIRED_REASON = 'Lote vencido: bloqueado automaticamente até o registro da perda e do descarte';

export interface ExpiryResult {
  tenants: number;
  /** Saldos (unidade × lote) que ganharam o bloqueio do vencido nesta passada. */
  balances: number;
  doses: number;
  /** Itens de agendamento cuja reserva foi liberada (a agenda tentou outro lote pelo FEFO). */
  appointmentItems: number;
}

/**
 * Quarentena automática do vencido (ADR-0045 etapa 4, seção 10). A cada hora, em cada rede ativa e no fuso de cada
 * unidade, as doses de lote vencido que ainda não estão bloqueadas ganham o bloqueio `expired` (sem autor: é a rotina),
 * depois de liberar as reservas da agenda nesse lote (a agenda tenta outro lote pelo FEFO, como no bloqueio manual).
 *
 * Só o BLOQUEADO muda: o físico continua contado até a pessoa registrar a perda e o descarte. Nada é descartado pela
 * rotina, e o vencido nunca volta ao disponível (a `stock_post` recusa liberar lote vencido).
 *
 * Nos testes não agenda (use `runOnce`).
 */
@Injectable()
export class StockExpiryService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('StockExpiry');
  private timer: NodeJS.Timeout | undefined;
  private first: NodeJS.Timeout | undefined;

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
      this.timer = setInterval(tick, EXPIRY_INTERVAL_MS);
      this.timer.unref();
    }, EXPIRY_FIRST_RUN_MS);
    this.first.unref();
  }

  onModuleDestroy(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<ExpiryResult> {
    const result: ExpiryResult = { tenants: 0, balances: 0, doses: 0, appointmentItems: 0 };
    try {
      for (const tenantId of await this.jobTenants.activeTenantIds()) {
        result.tenants += 1;
        await this.db.runAs({ tenantId, userId: null }, async (tx) => {
          if (!(await this.jobTenants.stillActive(tx, tenantId))) return;
          const now = this.clock.now();
          // Os saldos com doses ainda fora do bloqueio em lote vencido no fuso da unidade (ordem lote → unidade, a
          // mesma das travas do recolhimento).
          const candidates = await tx.$queryRaw<{ unitId: string; lotId: string }[]>`
            SELECT b.unit_id AS "unitId", b.lot_id AS "lotId"
              FROM stock_balances b
              JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
              JOIN units u ON u.tenant_id = b.tenant_id AND u.id = b.unit_id
             WHERE b.on_hand > b.blocked AND l.expires_on < (${now}::timestamptz AT TIME ZONE u.timezone)::date
             ORDER BY b.lot_id, b.unit_id`;
          const byUnit = new Map<string, { lots: number; doses: number; items: number }>();
          const released: string[] = [];
          const lotIds: string[] = [];
          for (const c of candidates) {
            // As reservas da agenda nesse lote não servem mais (o vencido não se aplica): saem antes do bloqueio.
            // `releaseForBlock` é da agenda e pede um autor; a rotina não tem (o razão aceita vazio desde a etapa 4).
            const items = await releaseForBlock(tx, {
              unitId: c.unitId,
              lotId: c.lotId,
              doses: 'all',
              recordedBy: null as unknown as string,
              now,
            });
            const balance = await tx.stockBalance.findFirstOrThrow({
              where: { unitId: c.unitId, lotId: c.lotId },
              select: { onHand: true, reserved: true, blocked: true },
            });
            const free = balance.onHand - balance.reserved - balance.blocked;
            if (free > 0) {
              const block = await tx.stockBlock.create({
                data: {
                  tenantId,
                  scope: 'unit',
                  unitId: c.unitId,
                  lotId: c.lotId,
                  origin: 'expired',
                  reason: EXPIRED_REASON,
                  dosesInitial: free,
                  createdBy: null,
                },
                select: { id: true },
              });
              await postStock(tx, {
                unitId: c.unitId,
                lotId: c.lotId,
                kind: 'block',
                blocked: free,
                blockId: block.id,
                reason: 'expired',
                recordedBy: null,
              });
              await recordAffectedItems(tx, tenantId, block.id, items);
              const unit = byUnit.get(c.unitId) ?? { lots: 0, doses: 0, items: 0 };
              unit.lots += 1;
              unit.doses += free;
              unit.items += items.length;
              byUnit.set(c.unitId, unit);
              result.balances += 1;
              result.doses += free;
            }
            released.push(...items);
            lotIds.push(c.lotId);
          }
          // Depois de todos os bloqueios: cada item liberado tenta outro lote pelo FEFO (nunca um dos vencidos).
          if (released.length > 0) {
            await reReserve(tx, { tenantId, itemIds: released, excludeLotIds: lotIds, recordedBy: null });
            result.appointmentItems += released.length;
          }
          for (const [unitId, unit] of byUnit) {
            await this.audit.record(
              {
                tenantId,
                action: 'stock.expired_quarantined',
                outcome: 'success',
                actorUserId: null,
                unitId,
                changes: { units: 1, lots: unit.lots, doses: unit.doses, appointmentItems: unit.items },
              },
              tx,
            );
          }
        });
      }
      return result;
    } catch (error) {
      // Banco indisponível: tenta de novo na próxima passada (a API continua de pé).
      this.logger.warn({ err: (error as Error).name }, 'Falha na rotina do vencido');
      throw error;
    }
  }
}
