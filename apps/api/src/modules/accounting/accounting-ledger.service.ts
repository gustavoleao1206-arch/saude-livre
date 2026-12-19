import { Injectable } from '@nestjs/common';
import {
  accountingMonths,
  type AccountingEntryKind,
  type AccountingEntryPage,
  type AccountingEntryQueryParsed,
  type AccountingSection,
  type AccountingStatement,
  type AccountingStatementQuery,
  type AccountingTrialBalance,
  type AccountingTrialBalanceQuery,
  buildAccountingStatement,
  centsToMoney,
  compareAccountingCodes,
  moneyToCents,
} from '@sl/contracts';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { escapeLike } from '../../core/db/search.js';
import { CursorCodec, invalidCursor, pageFrom } from '../../core/pagination/cursor.js';
import { sql } from '../../core/tenancy/sql.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { dateOf, dateOrNull } from '../stock/stock-views.js';
import { accountingPeriod, accountingScope, ledgerUntil, money, monthStart, nextMonth } from './accounting-scope.js';

type Num = { toFixed(d: number): string };
const BALANCE = ['asset', 'liability', 'equity'];

interface EntryLineRow {
  readonly account_id: string;
  readonly code: string;
  readonly account: string;
  readonly cost_center_id: string | null;
  readonly cost_center: string | null;
  readonly amount: string;
}

/**
 * ADR-0056 — DRE, balancete e diário. Tudo sai da mesma fonte: os lançamentos gravados nos fechamentos e, no mês aberto, os
 * calculados dos fatos. `accounting.read`, só de rede.
 */
@Injectable()
export class AccountingLedgerService {
  constructor(
    private readonly db: TenantDb,
    private readonly cursors: CursorCodec,
  ) {}

  async statement(auth: RequestAuth, query: AccountingStatementQuery): Promise<AccountingStatement> {
    return this.db.run(async (tx) => {
      const period = await accountingPeriod(tx, auth.session.tenantId);
      const scope = await accountingScope(tx, query);
      const center = query.costCenterId ?? null;
      const rows = await tx.$queryRaw<
        {
          month: string;
          id: string;
          code: string;
          name: string;
          section: AccountingSection;
          deductible: boolean;
          balance: Num;
        }[]
      >`
        SELECT to_char(l.posted_on, 'YYYY-MM') AS month, a.id, a.code, a.name, a.section, l.deductible,
               sum(l.amount) AS balance
          FROM (${ledgerUntil(query.to, period)}) l
          JOIN accounting_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
         WHERE l.legal_entity_id = ANY(${scope.ids}::uuid[]) AND a.section <> ALL(${BALANCE}::text[])
           AND l.posted_on >= ${monthStart(query.from)}::date AND l.posted_on < ${monthStart(nextMonth(query.to))}::date
           AND (${center}::uuid IS NULL OR coalesce(l.cost_center_id, l.unit_id) = ${center}::uuid)
         GROUP BY 1, a.id, l.deductible
         ORDER BY 1`;
      return buildAccountingStatement(
        rows.map((r) => ({
          account: { id: r.id, code: r.code, name: r.name, section: r.section, deductible: r.deductible },
          month: r.month,
          balance: moneyToCents(money(r.balance)),
        })),
        accountingMonths(query.from, query.to),
        query.to >= period.openMonth,
      );
    });
  }

  /**
   * O resultado só acumula dentro do ano: em janeiro, o dos anos anteriores aparece no saldo de "Lucros ou prejuízos acumulados".
   * A transferência entre duas contas do Financeiro com a mesma conta contábil (a sangria) não conta como movimento.
   */
  async trialBalance(auth: RequestAuth, query: AccountingTrialBalanceQuery): Promise<AccountingTrialBalance> {
    return this.db.run(async (tx) => {
      const period = await accountingPeriod(tx, auth.session.tenantId);
      const scope = await accountingScope(tx, query);
      const start = monthStart(query.month);
      const year = `${query.month.slice(0, 4)}-01-01`;
      const sums = await tx.$queryRaw<
        { account_id: string; opening: Num | null; earlier: Num | null; debit: Num | null; credit: Num | null }[]
      >`
        WITH entry AS (
          SELECT l.account_id, l.posted_on, sum(l.amount) AS amount
            FROM (${ledgerUntil(query.month, period)}) l
           WHERE l.legal_entity_id = ANY(${scope.ids}::uuid[]) AND l.posted_on < ${monthStart(nextMonth(query.month))}::date
           GROUP BY l.account_id, l.posted_on, l.kind, l.source_id, l.legal_entity_id)
        SELECT e.account_id,
               sum(e.amount) FILTER (WHERE e.posted_on < ${start}::date
                 AND (a.section = ANY(${BALANCE}::text[]) OR e.posted_on >= ${year}::date)) AS opening,
               sum(e.amount) FILTER (WHERE e.posted_on < ${year}::date AND a.section <> ALL(${BALANCE}::text[])) AS earlier,
               sum(e.amount) FILTER (WHERE e.posted_on >= ${start}::date AND e.amount > 0) AS debit,
               -sum(e.amount) FILTER (WHERE e.posted_on >= ${start}::date AND e.amount < 0) AS credit
          FROM entry e
          JOIN accounting_accounts a ON a.id = e.account_id
         GROUP BY e.account_id`;
      const accounts = await tx.accountingAccount.findMany({
        select: { id: true, parentId: true, code: true, name: true, section: true, postable: true, systemKey: true },
      });

      const totals = new Map(accounts.map((a) => [a.id, { opening: 0n, debit: 0n, credit: 0n }]));
      const cents = (value: Num | null): bigint => moneyToCents(money(value));
      const retained = accounts.find((a) => a.systemKey === 'retained_earnings');
      const parents = new Map(accounts.map((a) => [a.id, a.parentId]));
      const post = (id: string, add: { opening: bigint; debit: bigint; credit: bigint }) => {
        for (let at: string | null | undefined = id; at; at = parents.get(at)) {
          const total = totals.get(at)!;
          total.opening += add.opening;
          total.debit += add.debit;
          total.credit += add.credit;
        }
      };
      let debit = 0n;
      let credit = 0n;
      for (const row of sums) {
        const add = { opening: cents(row.opening), debit: cents(row.debit), credit: cents(row.credit) };
        debit += add.debit;
        credit += add.credit;
        post(row.account_id, add);
        if (retained) post(retained.id, { opening: cents(row.earlier), debit: 0n, credit: 0n });
      }
      return {
        month: query.month,
        provisional: query.month >= period.openMonth,
        rows: treeOrder(accounts).flatMap(({ account, level }) => {
          const t = totals.get(account.id)!;
          if (t.opening === 0n && t.debit === 0n && t.credit === 0n) return [];
          return [
            {
              id: account.id,
              code: account.code,
              name: account.name,
              section: account.section as AccountingSection,
              postable: account.postable,
              level,
              opening: centsToMoney(t.opening),
              debit: centsToMoney(t.debit),
              credit: centsToMoney(t.credit),
              closing: centsToMoney(t.opening + t.debit - t.credit),
            },
          ];
        }),
        totals: { debit: centsToMoney(debit), credit: centsToMoney(credit) },
      };
    });
  }

  async entries(auth: RequestAuth, query: AccountingEntryQueryParsed): Promise<AccountingEntryPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('accounting_entries', owner, query.cursor) : null;
    const position = after ? /^(\d{4}-\d{2}-\d{2})\|([a-z_]+)\|([0-9a-f-]{36})$/.exec(after.name) : null;
    if (after && !position) throw invalidCursor();
    return this.db.run(async (tx) => {
      const period = await accountingPeriod(tx, auth.session.tenantId);
      const scope = await accountingScope(tx, query);
      const account = query.accountId ?? null;
      const center = query.costCenterId ?? null;
      const search = query.search ? `%${escapeLike(query.search)}%` : null;
      const rows = await tx.$queryRaw<
        {
          entry_id: string | null;
          number: number | null;
          kind: AccountingEntryKind;
          source_id: string;
          legal_entity_id: string;
          posted_on: Date;
          fact_on: Date | null;
          description: string;
          document: string | null;
          total: Num;
          lines: EntryLineRow[];
        }[]
      >`
        SELECT l.entry_id, l.number, l.kind, l.source_id, l.legal_entity_id, l.posted_on, min(l.fact_on) AS fact_on,
               min(l.description) AS description, min(l.document) AS document,
               sum(l.amount) FILTER (WHERE l.amount > 0) AS total,
               jsonb_agg(jsonb_build_object(
                 'account_id', a.id, 'code', a.code, 'account', a.name, 'amount', l.amount::text,
                 'cost_center_id', k.id, 'cost_center', k.name)
                 ORDER BY (l.amount > 0) DESC, a.code, abs(l.amount) DESC, l.rule) AS lines
          FROM (${ledgerUntil(query.month, period)}) l
          JOIN accounting_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
          LEFT JOIN accounting_cost_centers c ON c.tenant_id = l.tenant_id AND c.id = l.cost_center_id
          LEFT JOIN units u ON u.tenant_id = l.tenant_id AND u.id = l.unit_id
          LEFT JOIN LATERAL (
            SELECT coalesce(c.id, u.id) AS id, coalesce(c.name, u.name) AS name
             WHERE a.section <> ALL(${BALANCE}::text[])) k ON true
         WHERE l.legal_entity_id = ANY(${scope.ids}::uuid[])
           AND l.posted_on >= ${monthStart(query.month)}::date AND l.posted_on < ${monthStart(nextMonth(query.month))}::date
           AND (${query.kind ?? null}::text IS NULL OR l.kind = ${query.kind ?? null}::text)
           AND (${search}::text IS NULL OR l.description ILIKE ${search}::text OR l.document ILIKE ${search}::text)
           ${
             position
               ? sql`AND (l.posted_on, l.kind, l.legal_entity_id, l.source_id)
                         > (${position[1]}::date, ${position[2]}::text, ${position[3]}::uuid, ${after!.id}::uuid)`
               : sql``
           }
         GROUP BY l.posted_on, l.kind, l.legal_entity_id, l.source_id, l.entry_id, l.number
        HAVING (${account}::uuid IS NULL OR bool_or(a.id = ${account}::uuid))
           AND (${center}::uuid IS NULL OR bool_or(k.id = ${center}::uuid))
         ORDER BY l.posted_on, l.kind, l.legal_entity_id, l.source_id
         LIMIT ${query.limit + 1}`;
      const entities = new Map(scope.entities.map((e) => [e.id, e]));
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('accounting_entries', owner, {
          name: `${dateOf(last.posted_on)}|${last.kind}|${last.legal_entity_id}`,
          id: last.source_id,
        }),
      );
      return {
        items: page.items.map((r) => ({
          key: `${r.kind}:${r.source_id}:${r.legal_entity_id}`,
          number: r.number,
          kind: r.kind,
          postedOn: dateOf(r.posted_on),
          factOn: dateOrNull(r.fact_on),
          legalEntity: entities.get(r.legal_entity_id)!,
          description: r.description,
          document: r.document,
          total: money(r.total),
          lines: r.lines.map((l) => {
            const amount = moneyToCents(l.amount);
            return {
              account: { id: l.account_id, code: l.code, name: l.account },
              costCenter: l.cost_center_id && l.cost_center ? { id: l.cost_center_id, name: l.cost_center } : null,
              debit: amount > 0n ? centsToMoney(amount) : null,
              credit: amount < 0n ? centsToMoney(-amount) : null,
            };
          }),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }
}

/** A árvore do plano: cada grupo seguido do que está dentro dele, pela ordem dos códigos. */
export function treeOrder<T extends { id: string; parentId: string | null; code: string }>(
  accounts: readonly T[],
): { account: T; level: number }[] {
  const children = new Map<string | null, T[]>();
  for (const account of accounts) children.set(account.parentId, [...(children.get(account.parentId) ?? []), account]);
  const walk = (parent: string | null, level: number): { account: T; level: number }[] =>
    (children.get(parent) ?? [])
      .sort((a, b) => compareAccountingCodes(a.code, b.code))
      .flatMap((account) => [{ account, level }, ...walk(account.id, level + 1)]);
  return walk(null, 1);
}
