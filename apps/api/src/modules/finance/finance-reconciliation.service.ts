import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { AuditService } from '../../core/audit/audit.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { JobTenantsService } from '../../core/maintenance/job-tenants.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { RECONCILIATION_FIRST_RUN_MS, RECONCILIATION_INTERVAL_MS } from '../stock/stock-reconciliation.service.js';

/** Uma divergência já registrada nas últimas 20 h não é registrada de novo (API reiniciada no dia). */
const DEDUP_MS = 20 * 3_600_000;

export interface FinanceReconciliationResult {
  tenants: number;
  /** Redes com alguma divergência nesta passada. */
  tenantsWithDivergence: number;
  /** Eventos `finance.ledger_divergence` gravados. */
  recorded: number;
}

/**
 * Conferência DIÁRIA do razão financeiro (ADR-0011 §7; revisão da 4a, D6): para cada tenant ativo
 * (`job_tenant_ids()`), roda `finance_ledger_divergences()` numa transação do próprio tenant, como
 * sl_app e com o RLS de sempre:
 * - saldo × soma do razão;
 * - totais da venda × pagamentos e devoluções;
 * - dinheiro do balcão e transferências × movimentos;
 * - diferença da sessão fechada × razão;
 * - direitos de dose e recebíveis do balcão;
 * - receita lançada × doses aplicadas e serviços (ADR-0055), que a própria conferência completa.
 *
 * Com divergência, grava um evento `finance.ledger_divergence` por dia (resultado `failure`, só os
 * nomes das conferências e a contagem, sem valores nem dado pessoal) e um aviso no log com os ids.
 *
 * Roda 15 minutos depois de subir e, então, a cada 24 h, como a conferência do estoque. Nos testes não
 * agenda (use `runOnce`).
 */
@Injectable()
export class FinanceReconciliationService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('FinanceReconciliation');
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
      this.timer = setInterval(tick, RECONCILIATION_INTERVAL_MS);
      this.timer.unref();
    }, RECONCILIATION_FIRST_RUN_MS);
    this.first.unref();
  }

  onModuleDestroy(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<FinanceReconciliationResult> {
    const result: FinanceReconciliationResult = { tenants: 0, tenantsWithDivergence: 0, recorded: 0 };
    try {
      for (const tenantId of await this.jobTenants.activeTenantIds()) {
        result.tenants += 1;
        const missing = await this.db.runAs({ tenantId, userId: null }, async (tx) => {
          const rows = await tx.$queryRaw<{ check_name: string; ref_id: string }[]>`
            SELECT check_name, ref_id::text FROM finance_ledger_divergences()
            UNION ALL SELECT 'sale_revenue', sale_id::text FROM sale_revenue_divergences()
            ORDER BY check_name, ref_id`;
          if (rows.length === 0) return [];
          const sales = rows.filter((r) => r.check_name === 'sale_revenue').map((r) => r.ref_id);
          result.tenantsWithDivergence += 1;
          const checks = [...new Set(rows.map((r) => r.check_name))];
          this.logger.warn(
            { tenantId, checks, refs: rows.slice(0, 50).map((r) => r.ref_id) },
            'Divergência no livro-razão financeiro',
          );
          const recent = await tx.auditEvent.findFirst({
            where: {
              action: 'finance.ledger_divergence',
              occurredAt: { gte: new Date(this.clock.now().getTime() - DEDUP_MS) },
            },
            select: { id: true },
          });
          if (recent) return sales;
          // A conferência só lê; a rede suspensa no meio da rodada não ganha o registro (a trava da linha da rede vale
          // só para esta gravação, não para a leitura pesada).
          if (!(await this.jobTenants.stillActive(tx, tenantId))) return [];
          await this.audit.record(
            {
              tenantId,
              action: 'finance.ledger_divergence',
              outcome: 'failure',
              actorUserId: null,
              changes: { count: rows.length, checks },
            },
            tx,
          );
          result.recorded += 1;
          return sales;
        });
        for (const saleId of missing) await this.completeRevenue(tenantId, saleId);
      }
      return result;
    } catch (error) {
      // Banco indisponível: tenta de novo na próxima passada (a API continua de pé).
      this.logger.warn({ err: (error as Error).name }, 'Falha na conferência diária do razão financeiro');
      throw error;
    }
  }

  /**
   * ADR-0055: completa a receita que faltou lançar, uma venda por transação. Uma venda com problema não desfaz o
   * registro da divergência nem impede as outras. A rede suspensa no meio da rodada fica para depois.
   */
  private async completeRevenue(tenantId: string, saleId: string): Promise<void> {
    try {
      await this.db.runAs({ tenantId, userId: null }, async (tx) => {
        if (!(await this.jobTenants.stillActive(tx, tenantId))) return;
        await tx.$queryRaw`SELECT sale_revenue_sync(${tenantId}::uuid, ${saleId}::uuid)`;
      });
    } catch (error) {
      this.logger.warn({ err: (error as Error).name, tenantId, saleId }, 'Receita da venda ficou sem completar');
    }
  }
}
