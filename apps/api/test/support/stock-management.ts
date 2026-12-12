import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantFixture } from './fixtures.js';

/** Linhas da inteligência gerencial (ADR-0045 etapa 5) acrescentadas à rede de teste, para a matriz de RLS e a eliminação. */
export interface StockManagementFixture {
  routineRunId: string;
  scheduledReportId: string;
}

/**
 * Grava como a API (sl_app): uma regra de alerta mudada, uma execução concluída da rotina semanal (período sintético de
 * 2026) e o relatório que ela gravou (uma linha, só números da unidade de teste).
 */
export async function addStockManagementRows(client: PrismaClient, f: TenantFixture): Promise<StockManagementFixture> {
  const tenantId = f.tenantId;
  return runInTenantTransaction(client, { tenantId, userId: f.userId }, async (tx) => {
    await tx.stockAlertRule.create({
      data: { tenantId, kind: 'no_movement', enabled: true, priority: 'medium', threshold: 120, updatedBy: f.userId },
    });
    const run = await tx.stockRoutineRun.create({
      data: {
        tenantId,
        routine: 'weekly_stock_report',
        periodKey: '2026-W48',
        periodFrom: new Date('2026-11-23'),
        periodTo: new Date('2026-11-29'),
        attempt: 1,
        status: 'running',
      },
      select: { id: true },
    });
    const report = await tx.stockScheduledReport.create({
      data: {
        tenantId,
        kind: 'weekly_stock',
        periodKey: '2026-W48',
        periodFrom: new Date('2026-11-23'),
        periodTo: new Date('2026-11-29'),
        runId: run.id,
        rowCount: 1,
        columns: [{ key: 'onHand', label: 'Físico', type: 'integer', cost: false }],
        rows: [{ unitId: f.unitId, cells: { onHand: 1 } }],
        totals: { onHand: 1 },
        notes: [],
      },
      select: { id: true },
    });
    await tx.stockRoutineRun.update({
      where: { id: run.id },
      data: { status: 'succeeded', finishedAt: new Date(), summary: { units: { [f.unitId]: { rows: 1 } } } },
    });
    return { routineRunId: run.id, scheduledReportId: report.id };
  });
}
