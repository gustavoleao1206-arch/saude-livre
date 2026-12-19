import { Injectable } from '@nestjs/common';
import {
  type CustomerAdvanceQuery,
  type CustomerAdvanceSale,
  type CustomerAdvanceSalePage,
  type CustomerAdvanceSaleQueryParsed,
  type CustomerAdvanceSummary,
} from '@sl/contracts';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { CursorCodec, invalidCursor, pageFrom } from '../../core/pagination/cursor.js';
import { type Sql, sql } from '../../core/tenancy/sql.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { advancePeriod } from './customer-advances.js';

type Num = { toFixed(d: number): string } | null;
const money = (v: Num): string => (v === null ? '0.00' : v.toFixed(2));
const iso = (d: Date): string => d.toISOString().slice(0, 10);

interface MovementRow {
  readonly opening: Num;
  readonly received: Num;
  readonly returned: Num;
  readonly recognized: Num;
  readonly receivable_change: Num;
  readonly closing: Num;
  readonly receivable: Num;
}
const movementOf = (r: MovementRow) => ({
  opening: money(r.opening),
  received: money(r.received),
  returned: money(r.returned),
  recognized: money(r.recognized),
  receivableChange: money(r.receivable_change),
  closing: money(r.closing),
  receivable: money(r.receivable),
});

/** O saldo de cada venda até o dia: recebido − devolvido − receita já lançada (positivo, adiantamento; negativo, a receber). */
export const saleBalances = (units: readonly string[], until: string): Sql => sql`
  SELECT v.unit_id, v.sale_id, sum(v.received) AS received, sum(v.returned) AS returned,
         sum(v.recognized) AS recognized, sum(v.received - v.returned - v.recognized) AS net
    FROM sale_customer_events v
   WHERE v.unit_id = ANY(${units}::uuid[]) AND v.occurred_on <= ${until}::date
   GROUP BY v.unit_id, v.sale_id`;

/** As doses de cada venda ainda sem aplicação, hoje, com o primeiro vencimento. */
const OPEN_DOSES = sql`
  SELECT e.sale_id, count(*)::int AS doses, min(e.usable_until) AS usable_until
    FROM dose_entitlements e
   WHERE e.status NOT IN ('applied', 'cancelled')
   GROUP BY e.sale_id`;

/**
 * Adiantamento de clientes (ADR-0055 §2.7): o que foi pago e ainda não virou dose aplicada. Tudo sai dos fatos com data da
 * visão `sale_customer_events`, então o saldo de qualquer dia é a soma até ele. `finance.read` na unidade da venda.
 */
@Injectable()
export class CustomerAdvancesService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly cursors: CursorCodec,
  ) {}

  private units(auth: RequestAuth, unitId: string | undefined): AccessibleUnit[] {
    const units = auth.units.filter(
      (u) => hasAt(auth.grants, u.id, 'finance.read') && (unitId === undefined || u.id === unitId),
    );
    if (unitId !== undefined && units.length === 0) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você lê o financeiro' }],
      });
    }
    return units;
  }

  async summary(auth: RequestAuth, query: CustomerAdvanceQuery): Promise<CustomerAdvanceSummary> {
    const units = this.units(auth, query.unitId);
    const ids = units.map((u) => u.id);
    const { from, until } = advancePeriod(query.month, units, this.clock.now());
    return this.db.run(async (tx) => {
      // Uma linha por unidade e a do total (unit_id nulo).
      const rows = await tx.$queryRaw<(MovementRow & { unit_id: string | null })[]>`
        WITH s AS (
          SELECT v.unit_id, v.sale_id,
                 coalesce(sum(v.received - v.returned - v.recognized) FILTER (WHERE v.occurred_on < ${from}::date), 0)
                   AS before,
                 sum(v.received - v.returned - v.recognized) AS after,
                 coalesce(sum(v.received) FILTER (WHERE v.occurred_on >= ${from}::date), 0) AS received,
                 coalesce(sum(v.returned) FILTER (WHERE v.occurred_on >= ${from}::date), 0) AS returned,
                 coalesce(sum(v.recognized) FILTER (WHERE v.occurred_on >= ${from}::date), 0) AS recognized
            FROM sale_customer_events v
           WHERE v.unit_id = ANY(${ids}::uuid[]) AND v.occurred_on <= ${until}::date
           GROUP BY v.unit_id, v.sale_id)
        SELECT s.unit_id, sum(greatest(s.before, 0)) AS opening, sum(s.received) AS received,
               sum(s.returned) AS returned, sum(s.recognized) AS recognized,
               sum(greatest(-s.after, 0) - greatest(-s.before, 0)) AS receivable_change,
               sum(greatest(s.after, 0)) AS closing, sum(greatest(-s.after, 0)) AS receivable
          FROM s GROUP BY GROUPING SETS ((s.unit_id), ())`;
      const [expired] = await tx.$queryRaw<{ sales: number; amount: Num }[]>`
        SELECT count(*)::int AS sales, sum(b.net) AS amount
          FROM (${saleBalances(ids, until)}) b
          JOIN units u ON u.id = b.unit_id
          JOIN (${OPEN_DOSES}) d ON d.sale_id = b.sale_id
         WHERE b.net > 0 AND d.usable_until < (${this.clock.now()}::timestamptz AT TIME ZONE u.timezone)::date`;
      const total = rows.find((r) => r.unit_id === null);
      const of = new Map(rows.filter((r) => r.unit_id !== null).map((r) => [r.unit_id, r]));
      const empty: MovementRow = {
        opening: null,
        received: null,
        returned: null,
        recognized: null,
        receivable_change: null,
        closing: null,
        receivable: null,
      };
      return {
        month: query.month,
        until,
        total: movementOf(total ?? empty),
        units: units
          .filter((u) => of.has(u.id))
          .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
          .map((u) => ({
            ...movementOf(of.get(u.id)!),
            unit: { id: u.id, name: u.name },
            legalEntity: { id: u.legalEntityId, cnpj: u.legalEntityCnpj, name: u.legalEntityName },
          })),
        expired: { sales: expired?.sales ?? 0, amount: money(expired?.amount ?? null) },
      };
    });
  }

  async sales(auth: RequestAuth, query: CustomerAdvanceSaleQueryParsed): Promise<CustomerAdvanceSalePage> {
    const units = this.units(auth, query.unitId);
    const { until } = advancePeriod(query.month, units, this.clock.now());
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('customer_advances', owner, query.cursor) : null;
    if (after && !/^\d{4}-\d{2}-\d{2}$/.test(after.name)) throw invalidCursor();
    const ids = units.map((u) => u.id);
    const rows = await this.db.run(
      (tx) => tx.$queryRaw<
        {
          sale_id: string;
          number: bigint;
          unit_id: string;
          unit_name: string;
          customer_kind: 'person' | 'company';
          confirmed_on: Date;
          received: Num;
          returned: Num;
          recognized: Num;
          balance: Num;
          open_doses: number | null;
          usable_until: Date | null;
          expired: boolean;
        }[]
      >`
        WITH b AS MATERIALIZED (
          SELECT * FROM (${saleBalances(ids, until)}) t
           WHERE ${query.situation === 'receivable' ? sql`t.net < 0` : sql`t.net > 0`})
        SELECT * FROM (
          SELECT b.sale_id, s.number, u.id AS unit_id, u.name AS unit_name, s.customer_kind,
                 (s.confirmed_at AT TIME ZONE u.timezone)::date AS confirmed_on, b.received, b.returned, b.recognized,
                 abs(b.net) AS balance, d.doses AS open_doses, d.usable_until,
                 coalesce(d.usable_until < (${this.clock.now()}::timestamptz AT TIME ZONE u.timezone)::date, false)
                   AS expired
            FROM b
            JOIN sales s ON s.id = b.sale_id
            JOIN units u ON u.id = b.unit_id
            LEFT JOIN (${OPEN_DOSES}) d ON d.sale_id = b.sale_id) x
         WHERE (${query.situation !== 'expired'} OR x.expired)
           AND (${after?.name ?? null}::date IS NULL
                OR (x.confirmed_on, x.sale_id) > (${after?.name ?? null}::date, ${after?.id ?? null}::uuid))
         ORDER BY x.confirmed_on, x.sale_id
         LIMIT ${query.limit + 1}`,
    );
    const page = pageFrom(rows, query.limit, (last) =>
      this.cursors.encodeName('customer_advances', owner, { name: iso(last.confirmed_on), id: last.sale_id }),
    );
    return {
      items: page.items.map((r): CustomerAdvanceSale => ({
        sale: { id: r.sale_id, number: Number(r.number) },
        unit: { id: r.unit_id, name: r.unit_name },
        customerKind: r.customer_kind,
        confirmedOn: iso(r.confirmed_on),
        received: money(r.received),
        returned: money(r.returned),
        recognized: money(r.recognized),
        balance: money(r.balance),
        openDoses: r.open_doses ?? 0,
        usableUntil: r.usable_until ? iso(r.usable_until) : null,
        expired: r.expired,
      })),
      nextCursor: page.nextCursor,
    };
  }
}
