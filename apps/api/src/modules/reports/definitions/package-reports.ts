import { moneyToCents } from '@sl/contracts';
import type { PackageReportsService } from '../../packages/package-reports.service.js';
import type { RawRow } from '../report-table.js';
import { dimsOf, type ReportRunner } from './definition.js';

/**
 * REL-07 e REL-08 (seção 16.6): adaptadores do serviço dos relatórios dos pacotes (M09, C-27a). Só traduzem para o
 * envelope; nenhum SQL repetido. O serviço abre a própria transação e confere a unidade de novo.
 */
export const packagesReport = (service: PackageReportsService): ReportRunner => ({
  code: 'packages',
  async run({ auth, query, period }) {
    if (!period) throw new Error('packages exige período');
    const report = await service.summary(auth, {
      unitId: query.unitIds[0]!,
      from: period.from,
      to: period.to,
      ...(query.packageId ? { packageId: query.packageId } : {}),
      ...(query.vaccineId ? { vaccineId: query.vaccineId } : {}),
    });
    const notes = [
      `Pessoas a chamar: ${String(report.toCall.people)} (${String(report.toCall.doses)} doses), com a previsão até o fim do período.`,
      'Doses a aplicar, agendadas e vencidas: a situação de hoje das vendidas na unidade.',
    ];
    if (query.groupBy === 'vaccine') {
      return {
        notes,
        rows: report.byVaccine.map((row) => ({
          key: row.vaccineId,
          dims: dimsOf('vaccine', [row.vaccineName]),
          measures: { ...row.doses },
        })),
      };
    }
    return {
      notes,
      rows: report.byPackage.map((row) => ({
        key: row.packageId,
        dims: dimsOf('package', [row.packageName]),
        measures: {
          sold: row.sold,
          total: moneyToCents(row.total),
          received: moneyToCents(row.received),
          toReceive: moneyToCents(row.toReceive),
          ...row.doses,
        },
      })),
    };
  },
});

/**
 * REL-08: a demanda de cada unidade pedida, somada por vacina. O que falta para o agendado é recalculado sobre a soma
 * (agendadas − disponível, nunca negativo), como o serviço faz para o conjunto de unidades.
 */
export const packageDemandReport = (service: PackageReportsService): ReportRunner => ({
  code: 'package-demand',
  async run({ auth, query, period }) {
    if (!period) throw new Error('package-demand exige período');
    const byVaccine = new Map<
      string,
      { name: string; packages: number; single: number; scheduled: number; available: number }
    >();
    for (const unitId of query.unitIds) {
      const demand = await service.demand(auth, {
        from: period.from,
        to: period.to,
        unitId,
        ...(query.vaccineId ? { vaccineId: query.vaccineId } : {}),
      });
      for (const item of demand.items) {
        const entry = byVaccine.get(item.vaccineId) ?? {
          name: item.vaccineName,
          packages: 0,
          single: 0,
          scheduled: 0,
          available: 0,
        };
        entry.packages += item.toDeliver.packages;
        entry.single += item.toDeliver.single;
        entry.scheduled += item.scheduled;
        entry.available += item.stock.reduce((sum, stock) => sum + stock.available, 0);
        byVaccine.set(item.vaccineId, entry);
      }
    }
    const rows: RawRow[] = [...byVaccine.entries()].map(([vaccineId, entry]) => ({
      key: vaccineId,
      dims: dimsOf('vaccine', [entry.name]),
      measures: {
        toDeliverPackages: entry.packages,
        toDeliverSingle: entry.single,
        scheduled: entry.scheduled,
        available: entry.available,
        missingForScheduled: Math.max(0, entry.scheduled - entry.available),
      },
    }));
    return { rows, notes: ['Disponível hoje: em mãos, menos o reservado e o bloqueado, nos lotes não vencidos.'] };
  },
});
