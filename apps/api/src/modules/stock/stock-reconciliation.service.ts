import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { AuditService } from '../../core/audit/audit.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { JobTenantsService } from '../../core/maintenance/job-tenants.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';

/** Intervalo da conferência (24 horas). */
export const RECONCILIATION_INTERVAL_MS = 86_400_000;
/** Uma divergência já registrada nas últimas 20 h não é registrada de novo (API reiniciada no dia). */
const DEDUP_MS = 20 * 3_600_000;

export interface ReconciliationResult {
  tenants: number;
  /** Unidades com saldo divergente encontradas nesta passada. */
  unitsWithDivergence: number;
  /** Eventos `stock.ledger_divergence` gravados (menos que as unidades quando já havia registro recente). */
  recorded: number;
}

/**
 * Conferência DIÁRIA do saldo com o livro-razão e com os bloqueios (M04 2.4.7, ADR-0010).
 *
 * Para cada tenant ativo (`job_tenant_ids()`), roda `stock_ledger_divergences()` numa transação do
 * próprio tenant, como sl_app e com o RLS de sempre. Em cada unidade com divergência grava um evento
 * de auditoria `stock.ledger_divergence` (resultado `failure`, só a contagem, sem dado pessoal) e um
 * aviso no log com os ids.
 *
 * Os alertas do estoque (`GET /stock/alerts`) já mostram a divergência na hora. O job deixa a prova
 * diária na auditoria.
 *
 * Roda ao subir e a cada 24 h. Nos testes não agenda (use `runOnce`).
 */
@Injectable()
export class StockReconciliationService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('StockReconciliation');
  private timer: NodeJS.Timeout | undefined;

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
    this.timer = setInterval(tick, RECONCILIATION_INTERVAL_MS);
    this.timer.unref();
    tick();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<ReconciliationResult> {
    const result: ReconciliationResult = { tenants: 0, unitsWithDivergence: 0, recorded: 0 };
    try {
      for (const tenantId of await this.jobTenants.activeTenantIds()) {
        result.tenants += 1;
        await this.db.runAs({ tenantId, userId: null }, async (tx) => {
          const units = await tx.$queryRaw<{ unit_id: string; n: number }[]>`
            SELECT unit_id::text, count(*)::int AS n FROM stock_ledger_divergences() GROUP BY unit_id ORDER BY unit_id`;
          for (const { unit_id: unitId, n } of units) {
            result.unitsWithDivergence += 1;
            this.logger.warn({ tenantId, unitId, lots: n }, 'Saldo divergente do livro-razão');
            const recent = await tx.auditEvent.findFirst({
              where: {
                action: 'stock.ledger_divergence',
                unitId,
                occurredAt: { gte: new Date(this.clock.now().getTime() - DEDUP_MS) },
              },
              select: { id: true },
            });
            if (recent) continue;
            await this.audit.record(
              {
                tenantId,
                action: 'stock.ledger_divergence',
                outcome: 'failure',
                actorUserId: null,
                unitId,
                changes: { count: n },
              },
              tx,
            );
            result.recorded += 1;
          }
        });
      }
      return result;
    } catch (error) {
      // Banco indisponível: tenta de novo na próxima passada (a API continua de pé).
      this.logger.warn({ err: (error as Error).name }, 'Falha na conferência diária do livro-razão');
      throw error;
    }
  }
}
