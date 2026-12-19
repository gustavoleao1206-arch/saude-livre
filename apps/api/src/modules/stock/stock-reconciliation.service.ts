import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { AuditService } from '../../core/audit/audit.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { JobTenantsService } from '../../core/maintenance/job-tenants.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { pendingLedgerDivergences } from './stock-pending-rules.js';

/** Intervalo da conferência (24 horas). */
export const RECONCILIATION_INTERVAL_MS = 86_400_000;
/**
 * Primeira passada 15 minutos depois de subir, não na subida. A conferência é diária e não precisa
 * disputar o banco com a partida da API. Os testes que sobem a API em produção também fecham antes
 * disso: na CI, uma passada imediata concorreu com o TRUNCATE do teste seguinte (deadlock).
 */
export const RECONCILIATION_FIRST_RUN_MS = 15 * 60_000;
/** Uma divergência já registrada nas últimas 20 h não é registrada de novo (API reiniciada no dia). */
const DEDUP_MS = 20 * 3_600_000;

export interface ReconciliationResult {
  tenants: number;
  /** Unidades com saldo divergente encontradas nesta passada. */
  unitsWithDivergence: number;
  /** CNPJs com a posição de custo diferente da soma dos lançamentos (ADR-0053). */
  entitiesWithCostDivergence: number;
  /** Eventos gravados (menos que as divergências quando já havia registro recente). */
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
 * (ADR-0053) A mesma passada confere o custo médio: em cada CNPJ com a posição diferente dos lançamentos, um evento
 * `stock.cost_divergence`, também só com a contagem.
 *
 * Os alertas do estoque (`GET /stock/alerts`) já mostram a divergência na hora. O job deixa a prova
 * diária na auditoria.
 *
 * Roda 15 minutos depois de subir e, então, a cada 24 h. Nos testes não agenda (use `runOnce`).
 */
@Injectable()
export class StockReconciliationService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('StockReconciliation');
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

  async runOnce(): Promise<ReconciliationResult> {
    const result: ReconciliationResult = {
      tenants: 0,
      unitsWithDivergence: 0,
      entitiesWithCostDivergence: 0,
      recorded: 0,
    };
    try {
      for (const tenantId of await this.jobTenants.activeTenantIds()) {
        result.tenants += 1;
        await this.db.runAs({ tenantId, userId: null }, async (tx) => {
          const lots = await tx.$queryRaw<{ unit_id: string; n: number }[]>`
            SELECT unit_id::text, count(*)::int AS n FROM stock_ledger_divergences() GROUP BY unit_id ORDER BY unit_id`;
          // (0.57.0) Também o cadastro pendente cujas doses não batem com o razão dele.
          const pending = new Map<string, number>();
          for (const d of await pendingLedgerDivergences(tx)) pending.set(d.unitId, (pending.get(d.unitId) ?? 0) + 1);
          const counts = new Map(lots.map((l) => [l.unit_id, l.n]));
          for (const unitId of pending.keys()) if (!counts.has(unitId)) counts.set(unitId, 0);
          const units = [...counts]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([unitId, n]) => ({ unit_id: unitId, n, pendingItems: pending.get(unitId) ?? 0 }));
          for (const { unit_id: unitId, n, pendingItems } of units) {
            result.unitsWithDivergence += 1;
            this.logger.warn({ tenantId, unitId, lots: n, pendingItems }, 'Saldo divergente do livro-razão');
            const recent = await tx.auditEvent.findFirst({
              where: {
                action: 'stock.ledger_divergence',
                unitId,
                occurredAt: { gte: new Date(this.clock.now().getTime() - DEDUP_MS) },
              },
              select: { id: true },
            });
            if (recent) continue;
            // A conferência só lê; a rede suspensa no meio da rodada não ganha o registro (a trava da linha da rede
            // vale só para esta gravação, não para a leitura pesada).
            if (!(await this.jobTenants.stillActive(tx, tenantId))) return;
            await this.audit.record(
              {
                tenantId,
                action: 'stock.ledger_divergence',
                outcome: 'failure',
                actorUserId: null,
                unitId,
                changes: { count: n, ...(pendingItems > 0 ? { pendingItems } : {}) },
              },
              tx,
            );
            result.recorded += 1;
          }
          // (ADR-0053) A posição de custo de cada CNPJ contra a soma dos lançamentos e contra o físico com custo.
          // (ADR-0054 §11) E o saldo e o custo dos insumos contra o razão deles.
          const costs = await tx.$queryRaw<{ legal_entity_id: string; n: number; consumables: number }[]>`
            SELECT d.legal_entity_id::text, count(*)::int AS n, sum(d.consumable)::int AS consumables
              FROM (SELECT legal_entity_id, 0 AS consumable FROM stock_cost_divergences()
                    UNION ALL
                    SELECT legal_entity_id, 1 FROM consumable_divergences()) d
             GROUP BY d.legal_entity_id ORDER BY d.legal_entity_id`;
          for (const { legal_entity_id: legalEntityId, n, consumables } of costs) {
            result.entitiesWithCostDivergence += 1;
            this.logger.warn(
              { tenantId, legalEntityId, items: n, consumables },
              'Custo médio divergente dos lançamentos',
            );
            const recent = await tx.auditEvent.findFirst({
              where: {
                action: 'stock.cost_divergence',
                entityId: legalEntityId,
                occurredAt: { gte: new Date(this.clock.now().getTime() - DEDUP_MS) },
              },
              select: { id: true },
            });
            if (recent) continue;
            if (!(await this.jobTenants.stillActive(tx, tenantId))) return;
            await this.audit.record(
              {
                tenantId,
                action: 'stock.cost_divergence',
                outcome: 'failure',
                actorUserId: null,
                entityType: 'legal_entity',
                entityId: legalEntityId,
                changes: { legalEntityId, count: n, ...(consumables > 0 ? { consumables } : {}) },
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
