import { REPORT_MAX_ROWS, type ReportQueryParsed, ReportTableSchema } from '@sl/contracts';
import { describe, expect, it } from 'vitest';
import { buildReportTable, percentOf, type RawRow } from './report-table.js';

const U = '0190f5d6-0000-7000-8000-0000000000a1';
const query = (over: Partial<Omit<ReportQueryParsed, 'unitIds'>> = {}): ReportQueryParsed & { unitIds: string[] } => ({
  unitIds: [U],
  from: '2026-11-01',
  to: '2026-11-30',
  groupBy: 'vaccine',
  compare: 'none',
  vaccineId: null,
  packageId: null,
  lossReason: null,
  ...over,
});
const row = (key: string, vaccine: string, applied: number, reversed = 0): RawRow => ({
  key,
  dims: { vaccine },
  measures: { applied, reversed },
});
const base = {
  code: 'applied-doses' as const,
  units: [{ id: U, name: 'Serraria' }],
  generatedAt: new Date('2026-11-28T12:00:00Z'),
};

describe('montagem do relatório (ADR-0021)', () => {
  it('ordena pelo rótulo, soma os totais e confere com o esquema', () => {
    const table = buildReportTable({
      ...base,
      query: query(),
      current: { rows: [row('b', 'Hepatite B', 3, 1), row('a', 'Febre amarela', 5)] },
      previous: null,
      compared: null,
    });
    expect(ReportTableSchema.safeParse(table).success).toBe(true);
    expect(table.rows.map((r) => r.values.vaccine)).toEqual(['Febre amarela', 'Hepatite B']);
    expect(table.totals).toEqual({ vaccine: null, applied: 8, reversed: 1 });
    expect(table.truncated).toBe(false);
  });

  it('junta o período comparado pela chave: linha só de um lado entra com zero, e a variação é nula sem base', () => {
    const table = buildReportTable({
      ...base,
      query: query({ compare: 'previous_period' }),
      current: { rows: [row('a', 'Febre amarela', 6), row('n', 'Nova', 2)] },
      previous: { rows: [row('a', 'Febre amarela', 4), row('o', 'Antiga', 3)] },
      compared: { from: '2026-10-02', to: '2026-10-31' },
    });
    expect(ReportTableSchema.safeParse(table).success).toBe(true);
    const byKey = Object.fromEntries(table.rows.map((r) => [r.key, r.values]));
    expect(byKey.a).toMatchObject({ applied: 6, appliedPrevious: 4, appliedVariation: 50 });
    expect(byKey.n).toMatchObject({ applied: 2, appliedPrevious: 0, appliedVariation: null });
    expect(byKey.o).toMatchObject({ applied: 0, appliedPrevious: 3, appliedVariation: -100 });
    expect(table.totals).toMatchObject({ applied: 8, appliedPrevious: 7, appliedVariation: 14.3 });
    expect(table.query).toMatchObject({ comparedFrom: '2026-10-02', comparedTo: '2026-10-31' });
  });

  it('dinheiro em centavos vira texto; o percentual do total é recalculado; medida sem soma fica nula', () => {
    const losses = buildReportTable({
      ...base,
      code: 'losses',
      query: query({ groupBy: 'reason' }),
      current: {
        rows: [
          {
            key: 'broken',
            dims: { reason: 'Quebra' },
            measures: { approvedDoses: 2, approvedCost: 12_345n, pendingDoses: 1 },
          },
          {
            key: 'expired',
            dims: { reason: 'Vencimento' },
            measures: { approvedDoses: 1, approvedCost: 5n, pendingDoses: 0 },
          },
        ],
      },
      previous: null,
      compared: null,
    });
    expect(losses.totals).toEqual({ reason: null, approvedDoses: 3, approvedCost: '123.50', pendingDoses: 1 });
    const agenda = buildReportTable({
      ...base,
      code: 'appointments',
      query: query({ groupBy: 'unit' }),
      current: {
        rows: [
          {
            key: U,
            dims: { unit: 'Serraria' },
            measures: {
              scheduled: 10,
              attended: 6,
              noShow: 2,
              cancelled: 1,
              rescheduled: 1,
              open: 1,
              noShowRate: percentOf(2, 8),
            },
          },
        ],
      },
      previous: null,
      compared: null,
      percentTotal: (key, sums) => (key === 'noShowRate' ? percentOf(Number(sums.noShow), 9) : null),
    });
    expect(agenda.rows[0]!.values.noShowRate).toBe(25);
    expect(agenda.totals!.noShowRate).toBe(22.2);
    const expiry = buildReportTable({
      ...base,
      code: 'expiry',
      query: query({ from: null, to: null, groupBy: 'lot' }),
      current: {
        rows: [
          {
            key: 'l1',
            dims: { unit: 'Serraria', vaccine: 'Gripe', lot: 'L1', expiresOn: '2026-12-10' },
            measures: { daysLeft: 12, onHand: 4, cost: 400n },
          },
        ],
      },
      previous: null,
      compared: null,
      noTotal: ['daysLeft'],
    });
    expect(expiry.totals).toMatchObject({ daysLeft: null, onHand: 4, cost: '4.00' });
    expect(ReportTableSchema.safeParse(expiry).success).toBe(true);
  });

  it('valor restrito nulo deixa o total nulo; relatório vazio não tem totais', () => {
    const table = buildReportTable({
      ...base,
      code: 'cash-sessions',
      query: query({ groupBy: 'operator' }),
      current: {
        rows: [
          {
            key: 'op1',
            dims: { operator: 'Caixa Um' },
            measures: {
              sessions: 2,
              cashReceived: 1000n,
              otherReceived: 0n,
              expenses: 0n,
              incomes: 0n,
              difference: null,
              sessionsWithDifference: null,
            },
          },
        ],
      },
      previous: null,
      compared: null,
    });
    expect(table.totals).toMatchObject({ sessions: 2, cashReceived: '10.00', difference: null });
    const empty = buildReportTable({ ...base, query: query(), current: { rows: [] }, previous: null, compared: null });
    expect(empty.totals).toBeNull();
    expect(empty.rows).toEqual([]);
  });

  it('corta em REPORT_MAX_ROWS, mas soma todas as linhas', () => {
    const rows = Array.from({ length: REPORT_MAX_ROWS + 2 }, (_, i) =>
      row(`k${String(i).padStart(6, '0')}`, `V${String(i).padStart(6, '0')}`, 1),
    );
    const table = buildReportTable({ ...base, query: query(), current: { rows }, previous: null, compared: null });
    expect(table.truncated).toBe(true);
    expect(table.rows).toHaveLength(REPORT_MAX_ROWS);
    expect(table.totals!.applied).toBe(REPORT_MAX_ROWS + 2);
  });
});
