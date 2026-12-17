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
 * REL-08 usa o mesmo cálculo da tela. Uma filial com sobra não compensa a falta de outra
 * sem remanejamento efetivo. A consulta respeita o subconjunto autorizado para a exportação.
 */
export const packageDemandReport = (service: PackageReportsService): ReportRunner => ({
  code: 'package-demand',
  async run({ auth, query, period }) {
    if (!period) throw new Error('package-demand exige período');
    const demand = await service.demand(
      auth,
      {
        from: period.from,
        to: period.to,
        vaccineId: query.vaccineId ?? undefined,
      },
      query.unitIds,
    );
    const rows: RawRow[] = demand.items.map((item) => ({
      key: item.vaccineId,
      dims: dimsOf('vaccine', [item.vaccineName]),
      measures: {
        toDeliverPackages: item.toDeliver.packages,
        toDeliverSingle: item.toDeliver.single,
        scheduled: item.scheduled,
        available: item.stock.reduce((sum, stock) => sum + stock.available, 0),
        missingForScheduled: item.missingForScheduled,
        reserved: item.coverage?.reserved ?? null,
        fromFreeStock: item.coverage?.fromFreeStock ?? null,
        fromOrders: item.coverage?.fromOrders ?? null,
        projectedMissing: item.coverage?.projectedMissing ?? null,
        withoutDate: item.coverage?.withoutDate ?? null,
      },
      text: { firstShortage: item.coverage?.firstShortage ?? null },
    }));
    return {
      rows,
      notes: [
        'A entregar inclui compromissos já agendados. Não some os dois indicadores.',
        'A falta considera cada unidade separadamente, descontando as reservas vinculadas e o saldo livre válido na data do atendimento.',
        'A projeção considera o saldo de pedidos enviados com chegada prevista em tempo. Confira a entrega e a validade antes de contar com essas doses.',
      ],
    };
  },
});
