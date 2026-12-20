import { Injectable } from '@nestjs/common';
import {
  type CardDue,
  type CardReceivablesQuery,
  type CardReceivablesReport,
  type CardReceived,
  centsToMoney,
  type MissingDocumentPage,
  type MissingDocumentQueryParsed,
  moneyToCents,
} from '@sl/contracts';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { monthStart, nextMonth } from '../accounting/accounting-scope.js';
import { dateOf } from '../stock/stock-views.js';
import { readableUnits } from './bank-access.js';

type Num = { toFixed(d: number): string };
const m2 = (v: Num): string => v.toFixed(2);
const cents = (v: Num): bigint => moneyToCents(m2(v));

type DueCents = Record<Exclude<keyof CardDue, 'titles'>, bigint> & { titles: number };
type ReceivedCents = Record<'gross' | 'fee' | 'adjustments' | 'debits' | 'amount', bigint>;
const noDue = (): DueCents => ({
  titles: 0,
  gross: 0n,
  fee: 0n,
  net: 0n,
  settled: 0n,
  writtenOff: 0n,
  overdue: 0n,
  upcoming: 0n,
});
const noReceived = (): ReceivedCents => ({ gross: 0n, fee: 0n, adjustments: 0n, debits: 0n, amount: 0n });

/** Parte sobre o todo, em porcentagem com duas casas, arredondada. */
const percent = (part: bigint, total: bigint): string => {
  const scaled = (part < 0n ? -part : part) * 1_000_000n;
  const value = (scaled / total + 50n) / 100n;
  const text = centsToMoney(value);
  return part < 0n && value > 0n ? `-${text}` : text;
};

const dueView = (d: DueCents): CardDue => ({
  titles: d.titles,
  gross: centsToMoney(d.gross),
  fee: centsToMoney(d.fee),
  net: centsToMoney(d.net),
  settled: centsToMoney(d.settled),
  writtenOff: centsToMoney(d.writtenOff),
  overdue: centsToMoney(d.overdue),
  upcoming: centsToMoney(d.upcoming),
});
const receivedView = (r: ReceivedCents): CardReceived => ({
  gross: centsToMoney(r.gross),
  fee: centsToMoney(r.fee),
  adjustments: centsToMoney(r.adjustments),
  debits: centsToMoney(r.debits),
  amount: centsToMoney(r.amount),
  contractedPercent: r.gross > 0n ? percent(r.fee, r.gross) : null,
  // O ajuste negativo é taxa a mais; o positivo, a menos. O débito de cancelamento não é taxa.
  effectivePercent: r.gross > 0n ? percent(r.fee - r.adjustments, r.gross) : null,
});

/** ADR-0059 §7 e §8 — o acompanhamento dos cartões e as despesas sem documento. */
@Injectable()
export class FinanceChecksService {
  constructor(
    private readonly db: TenantDb,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  async cards(auth: RequestAuth, query: CardReceivablesQuery): Promise<CardReceivablesReport> {
    const from = monthStart(query.month);
    const until = monthStart(nextMonth(query.month));
    const units = readableUnits(auth);
    const entity = query.legalEntityId ?? null;
    const today = this.clock.now().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    return this.db.run(async (tx) => {
      const [due, received] = await Promise.all([
        tx.$queryRaw<
          {
            acquirer_id: string;
            due_on: Date;
            titles: number;
            gross: Num;
            fee: Num;
            net: Num;
            settled: Num;
            written_off: Num;
          }[]
        >`
          SELECT t.acquirer_id, t.due_on, count(*)::int AS titles, sum(t.amount) AS gross,
                 sum(t.amount - coalesce(t.net_amount, t.amount)) AS fee, sum(coalesce(t.net_amount, t.amount)) AS net,
                 sum(t.settled_amount) AS settled, sum(t.written_off_amount) AS written_off
            FROM finance_titles t
           WHERE t.origin = 'card' AND t.status <> 'cancelled' AND t.due_on >= ${from}::date AND t.due_on < ${until}::date
             AND (${units}::uuid[] IS NULL OR t.unit_id = ANY(${units}::uuid[]))
             AND (${entity}::uuid IS NULL OR t.legal_entity_id = ${entity}::uuid)
           GROUP BY 1, 2 ORDER BY 2, 1`,
        // A taxa do cadastro, na proporção do que foi baixado da parcela. O ajuste é do repasse inteiro: só para quem lê a rede.
        tx.$queryRaw<{ acquirer_id: string; gross: Num; fee: Num; adjustments: Num; debits: Num; amount: Num }[]>`
          WITH line AS (
            SELECT s.batch_id, t.acquirer_id, t.origin, s.principal, s.amount,
                   CASE WHEN t.origin = 'card'
                     THEN round(s.principal * t.amount / nullif(coalesce(t.net_amount, t.amount), 0), 2) ELSE 0 END AS gross
              FROM finance_settlements s
              JOIN finance_settlement_batches b ON b.id = s.batch_id
              JOIN finance_titles t ON t.id = s.title_id AND t.origin IN ('card', 'acquirer_debit')
             WHERE b.settled_on >= ${from}::date AND b.settled_on < ${until}::date AND s.reversed_at IS NULL
               AND b.direction = 'receivable' AND (${entity}::uuid IS NULL OR b.legal_entity_id = ${entity}::uuid)
               AND (${units}::uuid[] IS NULL OR t.unit_id = ANY(${units}::uuid[]))
          ), batch AS (
            SELECT l.batch_id, l.acquirer_id, sum(l.gross) AS gross,
                   sum(l.gross - l.principal) FILTER (WHERE l.origin = 'card') AS fee,
                   coalesce(sum(l.amount - l.principal) FILTER (WHERE l.origin = 'card'), 0) AS charges,
                   coalesce(-sum(l.amount) FILTER (WHERE l.origin = 'acquirer_debit'), 0) AS debits, sum(l.amount) AS amount
              FROM line l GROUP BY 1, 2
          )
          SELECT x.acquirer_id, sum(x.gross) AS gross, coalesce(sum(x.fee), 0) AS fee,
                 sum(x.charges + a.adjustment) AS adjustments, sum(x.debits) AS debits, sum(x.amount + a.adjustment) AS amount
            FROM batch x
            JOIN finance_settlement_batches b ON b.id = x.batch_id
           CROSS JOIN LATERAL (
             SELECT CASE WHEN ${units}::uuid[] IS NULL THEN coalesce(b.adjustment_amount, 0) ELSE 0 END AS adjustment) a
           GROUP BY 1`,
      ]);
      const ids = [...new Set([...due, ...received].map((r) => r.acquirer_id))];
      const acquirers = await tx.cardAcquirer.findMany({
        where: { id: { in: ids } },
        orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true },
      });
      const days: CardReceivablesReport['days'] = [];
      const dueOf = new Map<string, DueCents>();
      const total = { due: noDue(), received: noReceived() };
      for (const row of due) {
        const acquirer = acquirers.find((a) => a.id === row.acquirer_id)!;
        const dueOn = dateOf(row.due_on);
        const net = cents(row.net);
        const settled = cents(row.settled);
        const open = net - settled - cents(row.written_off);
        const late = dueOn < today;
        const mine = dueOf.get(acquirer.id) ?? noDue();
        dueOf.set(acquirer.id, mine);
        for (const sum of [mine, total.due]) {
          sum.titles += row.titles;
          sum.gross += cents(row.gross);
          sum.fee += cents(row.fee);
          sum.net += net;
          sum.settled += settled;
          sum.writtenOff += cents(row.written_off);
          if (late) sum.overdue += open;
          else sum.upcoming += open;
        }
        days.push({
          dueOn,
          acquirer,
          titles: row.titles,
          net: centsToMoney(net),
          settled: centsToMoney(settled),
          open: centsToMoney(open),
          status: open === 0n ? 'received' : settled > 0n ? 'partial' : late ? 'overdue' : 'upcoming',
        });
      }
      const receivedOf = new Map<string, ReceivedCents>();
      for (const row of received) {
        const mine = noReceived();
        receivedOf.set(row.acquirer_id, mine);
        for (const key of ['gross', 'fee', 'adjustments', 'debits', 'amount'] as const) {
          mine[key] = cents(row[key]);
          total.received[key] += mine[key];
        }
      }
      const order = new Map(acquirers.map((a, i) => [a.id, i]));
      return {
        month: query.month,
        acquirers: acquirers.map((a) => ({
          ...a,
          due: dueView(dueOf.get(a.id) ?? noDue()),
          received: receivedView(receivedOf.get(a.id) ?? noReceived()),
        })),
        total: { due: dueView(total.due), received: receivedView(total.received) },
        days: days.sort(
          (a, b) => a.dueOn.localeCompare(b.dueOn) || (order.get(a.acquirer.id) ?? 0) - (order.get(b.acquirer.id) ?? 0),
        ),
      };
    });
  }

  /** A mesma regra do fechamento (`AccountingClosingService.findings`), sem depender do início do Contábil. */
  async missingDocuments(auth: RequestAuth, query: MissingDocumentQueryParsed): Promise<MissingDocumentPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('missing_documents', owner, query.cursor) : null;
    const from = monthStart(query.month);
    const until = monthStart(nextMonth(query.month));
    const units = readableUnits(auth);
    return this.db.run(async (tx) => {
      const rows = await tx.$queryRaw<
        {
          id: string;
          description: string;
          counterparty_name: string;
          unit_name: string;
          category: string | null;
          day: Date;
          amount: Num;
          paid: boolean;
          count: number;
          total: Num;
        }[]
      >`
        WITH missing AS MATERIALIZED (
          SELECT t.id, t.description, t.counterparty_name, u.name AS unit_name, c.name AS category, d.day, t.amount,
                 t.status = 'settled' AS paid
            FROM finance_titles t
            JOIN units u ON u.id = t.unit_id
            LEFT JOIN finance_categories c ON c.id = t.category_id
            LEFT JOIN stock_receipts r ON r.id = t.stock_receipt_id
            LEFT JOIN nfe_documents n ON n.id = t.nfe_document_id
            LEFT JOIN fiscal_distribution_documents f ON f.id = t.distribution_document_id
           CROSS JOIN LATERAL (
             SELECT accounting_title_date(t.competence_on, t.recurring_id IS NOT NULL, t.due_on, t.issued_on) AS day) d
           WHERE t.direction = 'payable' AND t.origin IN ('manual', 'received_note', 'stock_receipt')
             AND t.status NOT IN ('to_review', 'cancelled') AND d.day >= ${from}::date AND d.day < ${until}::date
             AND coalesce(r.invoice_key::text, n.access_key::text, f.access_key, t.document_number) IS NULL
             AND (${units}::uuid[] IS NULL OR t.unit_id = ANY(${units}::uuid[]))
             AND NOT EXISTS (SELECT 1 FROM accounting_document_waivers w WHERE w.title_id = t.id AND w.revoked_at IS NULL)
             -- Folha e impostos não têm nota.
             AND NOT EXISTS (SELECT 1 FROM accounting_rules k JOIN accounting_accounts a ON a.id = k.account_id
                              WHERE k.rule = 'payable:' || t.category_id AND a.system_key IN ('payroll_payable', 'taxes_payable'))
        )
        SELECT m.*, s.count, s.total FROM (SELECT count(*)::int AS count, coalesce(sum(amount), 0) AS total FROM missing) s
          LEFT JOIN LATERAL (
            SELECT * FROM missing
             WHERE ${after?.name ?? null}::date IS NULL OR (day, id) > (${after?.name ?? null}::date, ${after?.id ?? null}::uuid)
             ORDER BY day, id LIMIT ${query.limit + 1}) m ON true
         ORDER BY m.day, m.id`;
      const summary = rows[0]!;
      const page = pageFrom(
        rows.filter((r) => r.id !== null),
        query.limit,
        (last) => this.cursors.encodeName('missing_documents', owner, { name: dateOf(last.day), id: last.id }),
      );
      return {
        items: page.items.map((r) => ({
          titleId: r.id,
          description: r.description,
          counterparty: r.counterparty_name,
          unitName: r.unit_name,
          category: r.category,
          on: dateOf(r.day),
          amount: m2(r.amount),
          paid: r.paid,
        })),
        nextCursor: page.nextCursor,
        count: summary.count,
        total: m2(summary.total),
      };
    });
  }
}
