import {
  centsToMoney,
  REPORT_GROUP_COLUMNS,
  REPORT_MAX_ROWS,
  type ReportCell,
  type ReportCode,
  type ReportColumnType,
  type ReportQueryParsed,
  type ReportTable,
  REPORT_CATALOG,
  reportColumns,
  reportMeasures,
  reportPreviousKey,
  reportVariation,
  reportVariationKey,
} from '@sl/contracts';

/** Valor bruto de uma medida: inteiro (número), dinheiro em centavos (bigint), percentual (número) ou nulo. */
export type MeasureValue = number | bigint | null;

/** Linha que a definição do relatório devolve: as colunas de rótulo e as medidas brutas. */
export interface RawRow {
  readonly key: string;
  readonly dims: Readonly<Record<string, ReportCell>>;
  readonly measures: Readonly<Record<string, MeasureValue>>;
  /** Medidas que não são números (texto, data, mês, data e hora), já no formato da célula; não somam no total. */
  readonly text?: Readonly<Record<string, string | null>>;
}

export interface RawResult {
  readonly rows: readonly RawRow[];
  readonly notes?: readonly string[];
}

export interface BuildReportInput {
  readonly code: ReportCode;
  readonly query: ReportQueryParsed & { readonly unitIds: string[] };
  readonly units: readonly { readonly id: string; readonly name: string }[];
  readonly generatedAt: Date;
  readonly current: RawResult;
  /** O período comparado (com comparação). */
  readonly previous: RawResult | null;
  readonly compared: { readonly from: string; readonly to: string } | null;
  /** O percentual dos totais, recalculado a partir das somas (nunca somado). */
  readonly percentTotal?: (key: string, sums: Readonly<Record<string, MeasureValue>>) => number | null;
  /** Medidas que não se somam no total (ex.: dias para vencer). */
  readonly noTotal?: readonly string[];
}

const isMoney = (type: ReportColumnType) => type === 'money' || type === 'signed_money';
/** Os tipos que somam no total (o percentual é recalculado à parte). */
const NUMERIC: ReadonlySet<ReportColumnType> = new Set(['integer', 'signed_integer', 'money', 'signed_money']);
const isNumeric = (type: ReportColumnType) => NUMERIC.has(type) || type === 'percent';

/** Célula do envelope a partir do valor bruto (centavos viram o texto com duas casas). */
export const toCell = (type: ReportColumnType, value: MeasureValue): ReportCell => {
  if (value === null) return null;
  if (isMoney(type)) return centsToMoney(BigInt(value));
  return Number(value);
};

/** Zero da medida para a linha que só existe no outro período (o percentual fica nulo). */
const zeroOf = (type: ReportColumnType): MeasureValue => (type === 'percent' ? null : isMoney(type) ? 0n : 0);

const add = (a: MeasureValue, b: MeasureValue): MeasureValue => {
  if (a === null || b === null) return null;
  if (typeof a === 'bigint' || typeof b === 'bigint') return BigInt(a) + BigInt(b);
  return a + b;
};

const variation = (current: MeasureValue, previous: MeasureValue): number | null =>
  current === null || previous === null ? null : reportVariation(Number(current), Number(previous));

const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
const compareCells = (a: ReportCell | undefined, b: ReportCell | undefined): number => {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return collator.compare(String(a), String(b));
};

interface Merged {
  readonly key: string;
  readonly dims: Readonly<Record<string, ReportCell>>;
  current: Readonly<Record<string, MeasureValue>> | null;
  previous: Readonly<Record<string, MeasureValue>> | null;
  text: Readonly<Record<string, string | null>>;
}

/**
 * Monta o `ReportTable` (ADR-0021): junta o período atual e o comparado pela chave da linha, ordena pelas colunas
 * de rótulo (datas e meses em ordem; textos em ordem alfabética pt-BR), corta em `REPORT_MAX_ROWS`, soma os totais
 * (com todas as linhas) e calcula a variação das medidas comparáveis.
 */
export function buildReportTable(input: BuildReportInput): ReportTable {
  const { code, query } = input;
  const dimColumns = REPORT_GROUP_COLUMNS[query.groupBy];
  const measures = reportMeasures(code, query.groupBy);
  const comparing = input.previous !== null;

  const merged = new Map<string, Merged>();
  for (const row of input.current.rows)
    merged.set(row.key, { key: row.key, dims: row.dims, current: row.measures, previous: null, text: row.text ?? {} });
  for (const row of input.previous?.rows ?? []) {
    const found = merged.get(row.key);
    if (found) found.previous = row.measures;
    else
      merged.set(row.key, {
        key: row.key,
        dims: row.dims,
        current: null,
        previous: row.measures,
        text: row.text ?? {},
      });
  }
  const all = [...merged.values()].sort((x, y) => {
    for (const column of dimColumns) {
      const order = compareCells(x.dims[column.key], y.dims[column.key]);
      if (order !== 0) return order;
    }
    return x.key < y.key ? -1 : x.key > y.key ? 1 : 0;
  });

  const valueOf = (row: Merged, side: 'current' | 'previous', key: string, type: ReportColumnType): MeasureValue => {
    const measures = row[side];
    return measures ? (measures[key] ?? null) : zeroOf(type);
  };

  const rows = all.slice(0, REPORT_MAX_ROWS).map((row) => {
    const values: Record<string, ReportCell> = {};
    for (const column of dimColumns) values[column.key] = row.dims[column.key] ?? null;
    for (const measure of measures) {
      if (!isNumeric(measure.type)) {
        values[measure.key] = row.text[measure.key] ?? null;
        continue;
      }
      const current = valueOf(row, 'current', measure.key, measure.type);
      values[measure.key] = toCell(measure.type, current);
      if (comparing && measure.comparable) {
        const previous = valueOf(row, 'previous', measure.key, measure.type);
        values[reportPreviousKey(measure.key)] = toCell(measure.type, previous);
        values[reportVariationKey(measure.key)] = variation(current, previous);
      }
    }
    return { key: row.key, values };
  });

  let totals: Record<string, ReportCell> | null = null;
  if (all.length > 0) {
    totals = {};
    const sums: Record<string, MeasureValue> = {};
    for (const column of dimColumns) totals[column.key] = null;
    for (const measure of measures) {
      const summable = NUMERIC.has(measure.type) && !(input.noTotal ?? []).includes(measure.key);
      const sum = (side: 'current' | 'previous') =>
        all.reduce<MeasureValue>(
          (acc, row) => add(acc, valueOf(row, side, measure.key, measure.type)),
          zeroOf(measure.type),
        );
      const current = summable ? sum('current') : null;
      sums[measure.key] = current;
      if (comparing && measure.comparable) {
        const previous = summable ? sum('previous') : null;
        totals[reportPreviousKey(measure.key)] = toCell(measure.type, previous);
        totals[reportVariationKey(measure.key)] = variation(current, previous);
      }
    }
    for (const measure of measures) {
      totals[measure.key] =
        measure.type === 'percent'
          ? (input.percentTotal?.(measure.key, sums) ?? null)
          : NUMERIC.has(measure.type)
            ? toCell(measure.type, sums[measure.key] ?? null)
            : null;
    }
  }

  const notes = [...new Set([...(input.current.notes ?? []), ...(input.previous?.notes ?? [])])];
  return {
    code,
    title: REPORT_CATALOG[code].title,
    generatedAt: input.generatedAt.toISOString(),
    query: {
      unitIds: query.unitIds,
      from: query.from,
      to: query.to,
      groupBy: query.groupBy,
      compare: query.compare,
      comparedFrom: input.compared?.from ?? null,
      comparedTo: input.compared?.to ?? null,
      vaccineId: query.vaccineId,
      packageId: query.packageId,
      lossReason: query.lossReason,
    },
    units: input.units.map((unit) => ({ id: unit.id, name: unit.name })),
    columns: reportColumns(code, query.groupBy, query.compare),
    rows,
    totals,
    notes,
    truncated: all.length > REPORT_MAX_ROWS,
  };
}

/** Percentual com uma casa (nulo sem base). */
export const percentOf = (part: number, whole: number): number | null =>
  whole === 0 ? null : Math.round((part / whole) * 1000) / 10;
