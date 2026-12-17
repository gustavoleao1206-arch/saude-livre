import { describe, expect, it } from 'vitest';
import { combineCoverage, coverAgenda, type AgendaDemand, type AvailableLot } from './package-coverage.js';

const now = new Date('2026-12-01T12:00:00Z');
const query = {
  now,
  from: '2026-12-01',
  to: '2026-12-31',
  unitId: 'pv',
  unitName: 'Ponta Verde',
  withoutDate: 4,
  lots: [],
  agenda: [],
  orders: [],
};
const visit = (date: string, doses: number, reservedLot: string | null = null): AgendaDemand => ({
  at: new Date(date + 'T15:00:00Z'),
  date,
  doses,
  reservedLot,
});
const lot = (id: string, free: number, reserved = 0, until = '2027-01-01T03:00:00Z'): AvailableLot => ({
  id,
  free,
  reserved,
  until: new Date(until),
  vials: [],
});

describe('Demanda de pacotes e doses avulsas', () => {
  it('8 agendadas, duas reservas próprias e três livres deixam três faltantes', () => {
    const { available, coverage } = coverAgenda({
      ...query,
      agenda: [visit(query.from, 2, 'A'), visit(query.from, 6)],
      lots: [lot('A', 3, 2), lot('B', 0, 6)],
    });
    expect(available).toBe(3);
    expect(coverage).toMatchObject({
      scheduled: 8,
      reserved: 2,
      fromFreeStock: 3,
      missing: 3,
      firstShortage: query.from,
      withoutDate: 4,
      projectedMissing: 3,
      days: [{ date: query.from, missing: 3 }],
    });
  });

  it('reserva encerrada, de outro lote ou vencida não pode cobrir a agenda', () => {
    const { coverage } = coverAgenda({
      ...query,
      agenda: [visit('2026-12-04', 1, 'vencido'), visit('2026-12-05', 1, 'inexistente'), visit('2026-12-06', 1)],
      lots: [lot('vencido', 1, 1, '2026-12-04T03:00:00Z'), lot('outro', 0, 3)],
    });
    expect(coverage).toMatchObject({
      scheduled: 3,
      reserved: 0,
      fromFreeStock: 0,
      missing: 3,
      firstShortage: '2026-12-04',
    });
  });

  it('respeita validade do frasco aberto e usa a sobra elegível antes dos lotes mais duráveis', () => {
    const opened = {
      ...lot('A', 5),
      vials: [
        { until: new Date('2026-12-01T11:00:00Z'), doses: 2 },
        { until: new Date('2026-12-01T16:00:00Z'), doses: 2 },
      ],
    };
    const { available, coverage } = coverAgenda({
      ...query,
      lots: [lot('B', 1), opened],
      agenda: [visit('2026-12-03', 3), visit(query.from, 1)],
    });
    expect(available).toBe(4);
    expect(coverage.days).toMatchObject([
      { fromFreeStock: 1, missing: 0 },
      { fromFreeStock: 2, missing: 1 },
    ]);
    expect(coverage.firstShortage).toBe('2026-12-03');
  });

  it('reserva em frasco aberto não encobre a falta depois da validade reduzida', () => {
    const { coverage } = coverAgenda({
      ...query,
      lots: [{ ...lot('A', 1, 4), vials: [{ until: new Date('2026-12-01T16:00:00Z'), doses: 4 }] }, lot('B', 1)],
      agenda: [visit(query.from, 1, 'A'), visit('2026-12-02', 3, 'A')],
    });
    // Hoje uma reserva usa uma sobra aberta. Amanhã restam uma selada em A e uma livre em B.
    expect(coverage).toMatchObject({ scheduled: 4, reserved: 2, fromFreeStock: 1, missing: 1 });
  });

  it('usa a sobra aberta hoje seja a reserva a de hoje ou a de amanhã, sem descartar o saldo lacrado', () => {
    const lots = [{ ...lot('A', 1, 1), vials: [{ until: new Date('2026-12-01T16:00:00Z'), doses: 1 }] }];
    for (const agenda of [
      [visit(query.from, 1, 'A'), visit('2026-12-02', 1)],
      [visit(query.from, 1), visit('2026-12-02', 1, 'A')],
    ]) {
      expect(coverAgenda({ ...query, lots, agenda })).toMatchObject({
        available: 1,
        coverage: { scheduled: 2, reserved: 1, fromFreeStock: 1, missing: 0 },
      });
    }
  });

  it('a agenda anterior ao período consome uma única vez, inclusive a entrega prevista', () => {
    const input = {
      ...query,
      from: '2026-12-10',
      lots: [lot('A', 3, 2)],
      agenda: [visit(query.from, 4), visit('2026-12-10', 2, 'A'), visit('2026-12-11', 3)],
      orders: [
        { date: query.from, doses: 2 },
        { date: '2026-12-13', doses: 13 },
      ],
    };
    expect(coverAgenda(input).coverage).toMatchObject({
      scheduled: 5,
      reserved: 2,
      fromFreeStock: 0,
      missing: 3,
      fromOrders: 1,
      projectedMissing: 2,
      firstShortage: '2026-12-11',
      firstProjectedShortage: '2026-12-11',
    });
    expect(coverAgenda(input)).toEqual(coverAgenda(input));
  });

  it('a entrada em tempo afeta apenas a projeção e o saldo real permanece igual', () => {
    const result = coverAgenda({
      ...query,
      agenda: [visit(query.from, 3), visit('2026-12-05', 4)],
      orders: [{ date: '2026-12-04', doses: 12 }],
    });
    expect(result).toMatchObject({
      available: 0,
      coverage: { missing: 7, fromOrders: 4, projectedMissing: 3, firstProjectedShortage: query.from },
    });
  });

  it('não compensa automaticamente a falta de uma unidade com o estoque da outra', () => {
    const first = coverAgenda({ ...query, agenda: [visit('2026-12-08', 3)] });
    const second = coverAgenda({
      ...query,
      unitId: 's',
      unitName: 'Serraria',
      lots: [lot('b', 24)],
      withoutDate: 0,
      agenda: [visit('2026-12-09', 1)],
    });
    expect(combineCoverage([first.coverage, second.coverage])).toMatchObject({
      scheduled: 4,
      fromFreeStock: 1,
      missing: 3,
      withoutDate: 4,
      firstShortage: '2026-12-08',
      projectedMissing: 3,
    });
  });

  it('preserva as identidades da memória de cálculo para uma agenda grande, sem alterar lotes ou reservas', () => {
    const batches = Array.from({ length: 1000 }, (_, i) => lot(String(i), i % 5, 1));
    const agenda = Array.from({ length: 30000 }, (_, i) => visit(query.from, 1, String(i % 1000)));
    const { coverage, available } = coverAgenda({
      ...query,
      lots: batches,
      agenda,
      orders: [{ date: query.from, doses: 160 }],
    });
    expect(coverage.reserved).toBe(1000);
    expect(coverage.fromFreeStock).toBe(available);
    expect(coverage.reserved + coverage.fromFreeStock + coverage.missing).toBe(coverage.scheduled);
    expect(coverage.projectedMissing + coverage.fromOrders).toBe(coverage.missing);
    expect(coverage.days).toHaveLength(1);
    expect(batches[3]).toMatchObject({ free: 3, reserved: 1 });
  });
});
