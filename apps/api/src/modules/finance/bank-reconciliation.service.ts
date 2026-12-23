import { Injectable } from '@nestjs/common';
import {
  BANK_LINE_OPTIONS_LIMIT,
  BANK_MATCH_WINDOWS,
  type BANK_OPTION_LISTS,
  type BankIgnoreReason,
  type BankLineOptions,
  type BankLineStatus,
  type BankMatchCandidate,
  type BankPendingMovementListQueryParsed,
  type BankPendingMovementPage,
  type BankReconciliation,
  type BankReconciliationCreateInput,
  type BankReconciliationKind,
  type BankReconciliationList,
  type BankReconciliationMovement,
  type BankResolutionSchema,
  type BankStatementLine,
  type BankStatementLineListQueryParsed,
  type BankStatementLinePage,
  type BankSuggestion,
  type BankSuggestionList,
  bankTitleMatch,
  type BankTitleOption,
  centsToMoney,
  FINANCE_MOVEMENT_KIND_LABELS,
  type FinanceMovementKind,
  type FinanceTitleOrigin,
  FinanceTitleSettledCreateRequestSchema,
  matchBankLines,
  MAX_BANK_RECONCILIATION_ITEMS,
  MAX_SETTLEMENT_LINES,
  moneyToCents,
  SettlementBatchCreateRequestSchema,
  type Withholding,
  withholdingsCents,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { databaseCodeOf } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { type Sql, sql } from '../../core/tenancy/sql.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { unitsWith } from '../purchases/purchase-rules.js';
import { dateOf, stampOf, userNames } from '../stock/stock-views.js';
import { type BankAccountRow, bankAccountOf, readableBankAccounts, writesAccount } from './bank-access.js';
import { FinanceSettlementsService, TITLES_NEEDING_APPROVAL } from './finance-settlements.service.js';
import { FinanceTitlesService } from './finance-titles.service.js';
import { withholdingsLeft } from './withholdings.js';

type Num = { toFixed(d: number): string };
type OptionList = (typeof BANK_OPTION_LISTS)[number];
type Resolution = z.output<typeof BankResolutionSchema>;
const m2 = (v: Num): string => v.toFixed(2);
const cents = (v: Num): bigint => moneyToCents(m2(v));
const abs = (v: bigint): bigint => (v < 0n ? -v : v);
const brDay = (day: string): string => day.split('-').reverse().join('/');
const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

const DAY_MS = 86_400_000;
const shift = (day: string, by: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + by * DAY_MS).toISOString().slice(0, 10);
/** Lançamentos do banco olhados por vez nas sugestões, do mais novo ao mais antigo. */
const SUGGESTION_LINES = 1000;
/** Cinquenta conciliações com baixa numa transação só. */
const RECONCILE_TIMEOUT_MS = 60_000;

const REFUSALS: Readonly<
  Record<
    string,
    | 'resource.not_found'
    | 'finance.bank_line_reconciled'
    | 'finance.movement_reconciled'
    | 'finance.reconciliation_mismatch'
    | 'finance.reconciliation_undone'
    | 'finance.invalid_transition'
  >
> = {
  bank_reconciliation_not_found: 'resource.not_found',
  bank_line_reconciled: 'finance.bank_line_reconciled',
  finance_movement_reconciled: 'finance.movement_reconciled',
  bank_reconciliation_mismatch: 'finance.reconciliation_mismatch',
  bank_reconciliation_undone: 'finance.reconciliation_undone',
  bank_reconciliation_state: 'finance.invalid_transition',
};

interface LineRow {
  id: string;
  account_id: string;
  posted_on: Date;
  amount: Num;
  memo: string;
  reference: string | null;
  status: BankLineStatus;
  reconciliation_id: string | null;
}
interface MovementRow {
  id: string;
  kind: FinanceMovementKind;
  business_date: Date;
  amount: Num;
  payment_id: string | null;
  refund_id: string | null;
  transfer_id: string | null;
  settlement_batch_id: string | null;
}
interface TitleRow {
  id: string;
  direction: 'receivable' | 'payable';
  origin: FinanceTitleOrigin;
  description: string;
  counterparty_name: string;
  counterparty_id: string | null;
  unit_name: string;
  acquirer_id: string | null;
  acquirer_name: string | null;
  issued_on: Date;
  due_on: Date | null;
  open: Num;
  /** O valor de venda do que falta receber: no cartão, `open` já vem sem a taxa. */
  gross: Num;
  settled_amount: Num;
  withholdings: unknown;
}

const LINE = sql`s.id, s.account_id, s.posted_on, s.amount, s.memo, s.reference, s.status, s.reconciliation_id`;
/** Os lançamentos do CRM da conta bancária, já sem o que foi estornado (`x.net`), e sem conciliação. */
const freeMovements = (accountId: string): Sql => sql`
  finance_movements m
  -- O mesmo que somar bank_movement_parts, movimento a movimento e pelos índices.
  CROSS JOIN LATERAL (
    SELECT m.amount
           + coalesce((SELECT sum(r.amount) FROM finance_movements r
                        WHERE r.reverses_id = m.id AND r.account_id = m.account_id AND r.kind = 'reversal'), 0)
           + coalesce((SELECT sum(r.amount) FROM finance_movements r
                        WHERE m.kind = 'settlement' AND r.settlement_batch_id = m.settlement_batch_id
                          AND r.account_id = m.account_id AND r.kind = 'settlement_reversal'), 0) AS net) x
 WHERE m.account_id = ${accountId}::uuid AND m.kind NOT IN ('opening', 'reversal', 'settlement_reversal') AND x.net <> 0
   AND NOT EXISTS (SELECT 1 FROM bank_reconciliation_items i WHERE i.movement_id = m.id AND i.active)`;
const MOVEMENT = sql`m.id, m.kind, m.business_date, x.net AS amount, m.payment_id, m.refund_id, m.transfer_id, m.settlement_batch_id`;

/** ADR-0059 §3 e §4 — os lançamentos do banco, o que pode ser o par de cada um, conciliar e desfazer. */
@Injectable()
export class BankReconciliationService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly settlements: FinanceSettlementsService,
    private readonly titles: FinanceTitlesService,
  ) {}

  // ---------------------------------------------------------------- lançamentos do banco

  async lines(auth: RequestAuth, query: BankStatementLineListQueryParsed): Promise<BankStatementLinePage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('bank_lines', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const account = await bankAccountOf(tx, auth, query.accountId);
      const rows = await tx.$queryRaw<LineRow[]>`
        SELECT ${LINE} FROM bank_line_states s
         WHERE s.account_id = ${account.id}::uuid
           AND (${query.status ?? null}::text IS NULL OR s.status = ${query.status ?? null}::text)
           AND (${query.from ?? null}::date IS NULL OR s.posted_on >= ${query.from ?? null}::date)
           AND (${query.to ?? null}::date IS NULL OR s.posted_on <= ${query.to ?? null}::date)
           AND (${query.amount ?? null}::numeric IS NULL OR abs(s.amount) = ${query.amount ?? null}::numeric)
           AND (${after?.name ?? null}::date IS NULL
                OR (s.posted_on, s.id) < (${after?.name ?? null}::date, ${after?.id ?? null}::uuid))
         ORDER BY s.posted_on DESC, s.id DESC LIMIT ${query.limit + 1}`;
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('bank_lines', owner, { name: dateOf(last.posted_on), id: last.id }),
      );
      return { items: await this.lineViews(tx, page.items), nextCursor: page.nextCursor };
    });
  }

  private async lineViews(tx: TenantTransactionClient, rows: readonly LineRow[]): Promise<BankStatementLine[]> {
    const reconciliations = await tx.bankReconciliation.findMany({
      where: { id: { in: rows.flatMap((r) => (r.reconciliation_id ? [r.reconciliation_id] : [])) } },
    });
    const names = await userNames(
      tx,
      reconciliations.map((r) => r.createdBy),
    );
    const byId = new Map(reconciliations.map((r) => [r.id, r]));
    return rows.map((r) => {
      const found = r.reconciliation_id ? byId.get(r.reconciliation_id) : undefined;
      return {
        ...this.lineCore(r),
        accountId: r.account_id,
        status: r.status,
        reconciliation: found
          ? {
              id: found.id,
              kind: found.kind as BankReconciliationKind,
              ignoreReason: found.ignoreReason as BankIgnoreReason | null,
              note: found.note,
              created: stampOf(names, found.createdAt, found.createdBy)!,
            }
          : null,
      };
    });
  }

  private lineCore(r: Pick<LineRow, 'id' | 'posted_on' | 'amount' | 'memo' | 'reference'>) {
    return { id: r.id, postedOn: dateOf(r.posted_on), amount: m2(r.amount), memo: r.memo, reference: r.reference };
  }

  // ---------------------------------------------------------------- lançamentos do CRM sem o par

  async movements(auth: RequestAuth, query: BankPendingMovementListQueryParsed): Promise<BankPendingMovementPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('bank_movements', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const account = await bankAccountOf(tx, auth, query.accountId);
      const rows = await tx.$queryRaw<(MovementRow & { covered: boolean })[]>`
        SELECT * FROM (
          SELECT ${MOVEMENT}, EXISTS (SELECT 1 FROM bank_statement_imports b WHERE b.account_id = m.account_id
                                        AND m.business_date BETWEEN b.period_start AND b.period_end) AS covered
            FROM ${freeMovements(account.id)}
             AND (${query.from ?? null}::date IS NULL OR m.business_date >= ${query.from ?? null}::date)
             AND (${query.to ?? null}::date IS NULL OR m.business_date <= ${query.to ?? null}::date)
             AND (${query.amount ?? null}::numeric IS NULL OR abs(x.net) = ${query.amount ?? null}::numeric)
             AND (${after?.name ?? null}::date IS NULL
                  OR (m.business_date, m.id) < (${after?.name ?? null}::date, ${after?.id ?? null}::uuid))) f
         WHERE ${query.covered ?? null}::boolean IS NULL OR f.covered = ${query.covered ?? null}::boolean
         ORDER BY f.business_date DESC, f.id DESC LIMIT ${query.limit + 1}`;
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('bank_movements', owner, { name: dateOf(last.business_date), id: last.id }),
      );
      const views = await this.movementViews(tx, account.id, page.items);
      return {
        items: views.map((v, i) => ({ ...v, covered: page.items[i]!.covered })),
        nextCursor: page.nextCursor,
      };
    });
  }

  /** O lançamento em palavras: a venda, a outra conta ou o que a baixa pagou. */
  private async movementViews(
    tx: TenantTransactionClient,
    accountId: string,
    rows: readonly MovementRow[],
  ): Promise<BankReconciliationMovement[]> {
    const ids = (pick: (r: MovementRow) => string | null) => rows.flatMap((r) => pick(r) ?? []);
    const [sales, transfers, batches] = await Promise.all([
      tx.$queryRaw<{ ref: string; number: number }[]>`
        SELECT p.id AS ref, s.number FROM sale_payments p JOIN sales s ON s.id = p.sale_id
         WHERE p.id = ANY(${ids((r) => r.payment_id)}::uuid[])
        UNION ALL
        SELECT f.id, s.number FROM sale_refunds f JOIN sales s ON s.id = f.sale_id
         WHERE f.id = ANY(${ids((r) => r.refund_id)}::uuid[])`,
      tx.$queryRaw<{ ref: string; name: string }[]>`
        SELECT t.id AS ref, a.name FROM finance_transfers t
          JOIN finance_accounts a ON a.id = CASE WHEN t.from_account_id = ${accountId}::uuid THEN t.to_account_id
                                                 ELSE t.from_account_id END
         WHERE t.id = ANY(${ids((r) => r.transfer_id)}::uuid[])`,
      tx.$queryRaw<{ ref: string; count: number; description: string; party: string }[]>`
        SELECT s.batch_id AS ref, count(*)::int AS count, min(t.description) AS description, min(t.counterparty_name) AS party
          FROM finance_settlements s JOIN finance_titles t ON t.id = s.title_id
         WHERE s.batch_id = ANY(${ids((r) => r.settlement_batch_id)}::uuid[]) GROUP BY 1`,
    ]);
    const describe = (r: MovementRow): string => {
      const batch = batches.find((b) => b.ref === r.settlement_batch_id);
      if (batch) return batch.count === 1 ? batch.description : `Baixa de ${batch.count} contas · ${batch.party}`;
      const base = FINANCE_MOVEMENT_KIND_LABELS[r.kind];
      const sale = sales.find((s) => s.ref === (r.payment_id ?? r.refund_id));
      if (sale) return `${base} · venda nº ${sale.number}`;
      const other = transfers.find((t) => t.ref === r.transfer_id);
      return other ? `${base} · ${other.name}` : base;
    };
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      businessDate: dateOf(r.business_date),
      amount: m2(r.amount),
      description: describe(r),
      settlementBatchId: r.settlement_batch_id,
      transferId: r.transfer_id,
    }));
  }

  // ---------------------------------------------------------------- o que pode ser o par

  /** As contas em aberto que a pessoa pode baixar nesta conta bancária. Da adquirente, o débito entra negativo. */
  private openTitles(tx: TenantTransactionClient, auth: RequestAuth, account: BankAccountRow, filter: Sql, order: Sql) {
    const units = unitsWith(auth.grants, auth.units, 'finance.write');
    return tx.$queryRaw<TitleRow[]>`
      SELECT t.id, t.direction, t.origin, t.description, t.counterparty_name,
             coalesce(t.company_id, t.supplier_id, t.acquirer_id) AS counterparty_id, u.name AS unit_name, t.acquirer_id,
             q.name AS acquirer_name, t.issued_on, t.due_on, t.settled_amount, t.withholdings,
             (coalesce(t.net_amount, t.amount) - t.settled_amount) * CASE WHEN t.direction = 'payable' THEN -1 ELSE 1 END AS open,
             round((coalesce(t.net_amount, t.amount) - t.settled_amount) * t.amount
                   / nullif(coalesce(t.net_amount, t.amount), 0), 2) AS gross
        FROM finance_titles t
        JOIN units u ON u.id = t.unit_id
        LEFT JOIN card_acquirers q ON q.id = t.acquirer_id
       WHERE t.legal_entity_id = ${account.legalEntityId}::uuid AND t.unit_id = ANY(${units}::uuid[])
         AND (${account.unitId}::uuid IS NULL OR t.unit_id = ${account.unitId}::uuid)
         AND t.status IN ('open', 'approved', 'partially_settled')
         AND NOT (t.direction = 'payable' AND t.status = 'open' AND t.origin = ANY(${[...TITLES_NEEDING_APPROVAL]}::text[]))
         AND coalesce(t.net_amount, t.amount) > t.settled_amount AND ${filter}
       ORDER BY ${order}`;
  }

  private async titleOptions(tx: TenantTransactionClient, rows: readonly TitleRow[]): Promise<BankTitleOption[]> {
    const partly = rows.filter((r) => Object.keys(r.withholdings ?? {}).length > 0);
    const settled = partly.length
      ? await tx.financeSettlement.findMany({
          where: { titleId: { in: partly.map((r) => r.id) }, reversedAt: null },
          select: { titleId: true, withholdings: true },
        })
      : [];
    return rows.map((r) => ({
      id: r.id,
      origin: r.origin,
      description: r.description,
      counterparty: r.counterparty_name,
      counterpartyId: r.counterparty_id,
      unitName: r.unit_name,
      issuedOn: dateOf(r.issued_on),
      dueOn: r.due_on ? dateOf(r.due_on) : null,
      open: m2(r.open),
      withholdings:
        r.direction === 'payable'
          ? withholdingsLeft(
              r.withholdings,
              settled.filter((s) => s.titleId === r.id).map((s) => s.withholdings),
            )
          : [],
    }));
  }

  /** Os repasses em aberto: as parcelas da mesma adquirente e do mesmo vencimento. Acima do limite da baixa, vêm sem as parcelas. */
  private async cardGroups(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    account: BankAccountRow,
    from: string,
    to: string,
  ) {
    const rows = await this.openTitles(
      tx,
      auth,
      account,
      sql`t.origin = 'card' AND t.acquirer_id IS NOT NULL
          AND coalesce(t.due_on, t.issued_on) BETWEEN ${from}::date AND ${to}::date`,
      sql`coalesce(t.due_on, t.issued_on), q.name, t.acquirer_id, t.id`,
    );
    const groups = new Map<string, TitleRow[]>();
    for (const row of rows) {
      const key = `${row.acquirer_id}|${dateOf(row.due_on ?? row.issued_on)}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    return [...groups].map(([key, titles]) => {
      const [id, dueOn] = key.split('|') as [string, string];
      return {
        key,
        acquirer: { id, name: titles[0]!.acquirer_name ?? '' },
        dueOn,
        open: titles.reduce((sum, t) => sum + cents(t.open), 0n),
        gross: titles.reduce((sum, t) => sum + cents(t.gross), 0n),
        installments: titles.length,
        titles: titles.length > MAX_SETTLEMENT_LINES ? [] : titles,
      };
    });
  }

  /** Os débitos em aberto das adquirentes. Não têm vencimento: a adquirente desconta de um repasse qualquer. */
  private cardDebits(tx: TenantTransactionClient, auth: RequestAuth, account: BankAccountRow, take: number) {
    return this.openTitles(
      tx,
      auth,
      account,
      sql`t.origin = 'acquirer_debit' AND t.acquirer_id IS NOT NULL`,
      sql`t.issued_on DESC, t.id DESC LIMIT ${take}`,
    );
  }

  private deposits(tx: TenantTransactionClient, account: BankAccountRow) {
    return tx.$queryRaw<{ id: string; from: string; sent_on: Date; amount: Num }[]>`
      SELECT t.id, a.name AS "from", m.business_date AS sent_on, t.amount
        FROM finance_transfers t
        JOIN finance_accounts a ON a.id = t.from_account_id
        JOIN finance_movements m ON m.transfer_id = t.id AND m.account_id = t.from_account_id AND m.kind = 'transfer_out'
       WHERE t.kind = 'deposit' AND t.status = 'in_transit' AND t.to_account_id = ${account.id}::uuid
       ORDER BY m.business_date DESC, t.id DESC LIMIT 500`;
  }

  async options(auth: RequestAuth, lineId: string): Promise<BankLineOptions> {
    return this.db.run(async (tx) => {
      const line = await this.lineOf(tx, auth, lineId);
      const account = await bankAccountOf(tx, auth, line.account_id, 'write');
      const on = dateOf(line.posted_on);
      const amount = m2(line.amount);
      const value = cents(line.amount);
      const incoming = value > 0n;
      const take = BANK_LINE_OPTIONS_LIMIT + 1;
      const [movements, titles, cards, debits, deposits, opposites, accounts] = await Promise.all([
        tx.$queryRaw<MovementRow[]>`
          SELECT ${MOVEMENT} FROM ${freeMovements(account.id)} AND sign(x.net) = sign(${amount}::numeric)
           ORDER BY x.net <> ${amount}::numeric, abs(m.business_date - ${on}::date), m.id LIMIT ${take}`,
        this.openTitles(
          tx,
          auth,
          account,
          sql`t.direction = ${incoming ? 'receivable' : 'payable'} AND t.origin NOT IN ('card', 'acquirer_debit')`,
          sql`coalesce(t.net_amount, t.amount) - t.settled_amount <> abs(${amount}::numeric),
              abs(coalesce(t.due_on, t.issued_on) - ${on}::date), t.id LIMIT ${take}`,
        ),
        incoming ? this.cardGroups(tx, auth, account, shift(on, -45), shift(on, 5)) : [],
        incoming ? this.cardDebits(tx, auth, account, take) : [],
        incoming ? this.deposits(tx, account) : [],
        tx.$queryRaw<LineRow[]>`
          SELECT ${LINE} FROM bank_line_states s
           WHERE s.account_id = ${account.id}::uuid AND s.reconciliation_id IS NULL AND s.amount = -(${amount}::numeric)
           ORDER BY abs(s.posted_on - ${on}::date), s.id LIMIT ${take}`,
        tx.financeAccount.findMany({
          // Do cofre para o banco, o caminho é o depósito.
          where: {
            legalEntityId: account.legalEntityId,
            id: { not: account.id },
            status: 'active',
            kind: { in: incoming ? ['bank'] : ['bank', 'safe'] },
          },
          orderBy: { nameKey: 'asc' },
          select: { id: true, name: true, unitId: true },
        }),
      ]);
      const near = <T>(items: T[], open: (item: T) => bigint, day: (item: T) => string): T[] =>
        items
          .map((item) => ({
            item,
            rank: [abs(open(item) - value), BigInt(Math.abs(Date.parse(day(item)) - Date.parse(on)))] as const,
          }))
          .sort((a, b) => Number(a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1]))
          .map((r) => r.item);
      const rankedCards = near(
        cards,
        (c) => c.open,
        (c) => c.dueOn,
      );
      const rankedDeposits = near(
        deposits,
        (d) => cents(d.amount),
        (d) => dateOf(d.sent_on),
      );
      const cut = <T>(items: T[]): T[] => items.slice(0, BANK_LINE_OPTIONS_LIMIT);
      const [view] = await this.lineViews(tx, [line]);
      const cardViews = [];
      for (const c of cut(rankedCards)) {
        cardViews.push({
          acquirer: c.acquirer,
          dueOn: c.dueOn,
          open: centsToMoney(c.open),
          installments: c.installments,
          titles: await this.titleOptions(tx, c.titles),
        });
      }
      return {
        line: view!,
        movements: await this.movementViews(tx, account.id, cut(movements)),
        titles: await this.titleOptions(tx, cut(titles)),
        cards: cardViews,
        cardDebits: (await this.titleOptions(tx, cut(debits))).map((t, i) => ({
          ...t,
          acquirerId: debits[i]!.acquirer_id!,
        })),
        deposits: cut(rankedDeposits).map((d) => ({
          id: d.id,
          from: d.from,
          sentOn: dateOf(d.sent_on),
          amount: m2(d.amount),
        })),
        opposites: cut(opposites).map((o) => this.lineCore(o)),
        accounts: accounts.filter((a) => writesAccount(auth, a)).map(({ id, name }) => ({ id, name })),
        truncated: Object.entries({ movements, titles, cards, cardDebits: debits, deposits, opposites }).flatMap(
          ([list, rows]) => (rows.length > BANK_LINE_OPTIONS_LIMIT ? [list as OptionList] : []),
        ),
      };
    });
  }

  private async lineOf(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<LineRow> {
    const [line] = await tx.$queryRaw<LineRow[]>`
      SELECT ${LINE} FROM bank_line_states s WHERE s.id = ${id}::uuid`;
    if (!line) throw new ProblemException('resource.not_found');
    await bankAccountOf(tx, auth, line.account_id);
    return line;
  }

  // ---------------------------------------------------------------- sugestões

  async suggestions(auth: RequestAuth, accountId: string): Promise<BankSuggestionList> {
    return this.db.run(async (tx) => {
      const account = await bankAccountOf(tx, auth, accountId, 'write');
      const rows = await tx.$queryRaw<LineRow[]>`
        SELECT ${LINE} FROM bank_line_states s WHERE s.account_id = ${account.id}::uuid AND s.status = 'pending'
         ORDER BY s.posted_on DESC, s.id DESC LIMIT ${SUGGESTION_LINES}`;
      if (rows.length === 0) return { items: [], total: 0 };
      const lines = rows.map((r) => ({ id: r.id, on: dateOf(r.posted_on), cents: cents(r.amount) }));
      const first = shift(lines.at(-1)!.on, -10);
      const last = shift(lines[0]!.on, 10);

      const movements = await tx.$queryRaw<MovementRow[]>`
        SELECT ${MOVEMENT} FROM ${freeMovements(account.id)} AND m.business_date BETWEEN ${first}::date AND ${last}::date
         ORDER BY m.business_date, m.id`;
      const paired = matchBankLines(
        lines,
        movements.map((m) => ({
          key: m.id,
          on: dateOf(m.business_date),
          cents: cents(m.amount),
          ...BANK_MATCH_WINDOWS.movement,
        })),
      );
      const views = new Map(
        (
          await this.movementViews(
            tx,
            account.id,
            paired.map((p) => movements.find((m) => m.id === p.key)!),
          )
        ).map((v) => [v.id, v]),
      );
      const found = new Map<string, Omit<BankSuggestion, 'line'>>();
      for (const p of paired) {
        const view = views.get(p.key)!;
        found.set(p.lineId, {
          kind: 'movement',
          label: view.description,
          on: view.businessDate,
          card: null,
          resolution: { kind: 'match', movementIds: [view.id] },
        });
      }

      // O que sobrou: o que ainda não entrou no CRM, tudo junto, para o mesmo valor em duas origens não virar palpite.
      const left = lines.filter((l) => !found.has(l.id));
      if (account.status === 'active' && left.length > 0) {
        const [deposits, cards, titleRows] = await Promise.all([
          this.deposits(tx, account),
          this.cardGroups(tx, auth, account, first, last),
          this.openTitles(
            tx,
            auth,
            account,
            sql`t.origin NOT IN ('card', 'acquirer_debit') AND coalesce(t.due_on, t.issued_on) BETWEEN ${first}::date AND ${last}::date`,
            sql`t.id`,
          ),
        ]);
        const titles = await this.titleOptions(tx, titleRows);
        const candidates: (BankMatchCandidate & Omit<BankSuggestion, 'line'>)[] = [
          ...deposits.map((d) => ({
            key: d.id,
            cents: cents(d.amount),
            ...BANK_MATCH_WINDOWS.deposit,
            kind: 'deposit' as const,
            label: `Depósito · ${d.from}`,
            on: dateOf(d.sent_on),
            card: null,
            resolution: { kind: 'deposit' as const, transferId: d.id, note: null },
          })),
          ...cards.flatMap((c) =>
            c.titles.length === 0
              ? []
              : [
                  {
                    key: c.key,
                    cents: c.open,
                    ...BANK_MATCH_WINDOWS.card,
                    kind: 'card' as const,
                    label: `Repasse ${c.acquirer.name} · ${c.titles.length === 1 ? '1 parcela' : `${c.titles.length} parcelas`}`,
                    on: c.dueOn,
                    card: {
                      gross: centsToMoney(c.gross),
                      fee: centsToMoney(c.gross - c.open),
                      net: centsToMoney(c.open),
                    },
                    resolution: this.settle(c.titles.map((t) => ({ id: t.id, open: m2(t.open), withholdings: [] }))),
                  },
                ],
          ),
          ...titles.map((t, i) => {
            const row = titleRows[i]!;
            const paid = cents(row.open) + (row.direction === 'payable' ? withholdingsCents(t.withholdings) : 0n);
            return {
              key: t.id,
              cents: paid,
              ...bankTitleMatch(t),
              kind: 'title' as const,
              label: `${t.description} · ${t.counterparty}`,
              card: null,
              resolution: this.settle([t]),
            };
          }),
        ];
        const byKey = new Map(candidates.map((c) => [c.key, c]));
        for (const p of matchBankLines(left, candidates)) {
          const { kind, label, on, card, resolution } = byKey.get(p.key)!;
          found.set(p.lineId, { kind, label, on, card, resolution });
        }
      }
      const items = rows.flatMap((r) => {
        const suggestion = found.get(r.id);
        return suggestion ? [{ line: this.lineCore(r), ...suggestion }] : [];
      });
      return { items: items.slice(0, MAX_BANK_RECONCILIATION_ITEMS), total: items.length };
    });
  }

  /** A baixa de tudo o que falta, com as retenções previstas. */
  private settle(
    titles: readonly { id: string; open: string; withholdings: Withholding[] }[],
  ): Extract<Resolution, { kind: 'settlement' }> {
    const zero = '0.00';
    return {
      kind: 'settlement',
      titles: titles.map((t) => ({
        titleId: t.id,
        principal: centsToMoney(abs(moneyToCents(t.open))),
        interest: zero,
        fine: zero,
        discount: zero,
        withheld: centsToMoney(withholdingsCents(t.withholdings)),
        withholdings: t.withholdings,
      })),
      adjustment: null,
    };
  }

  // ---------------------------------------------------------------- conciliar

  async create(
    auth: RequestAuth,
    client: ClientInfo,
    input: BankReconciliationCreateInput,
  ): Promise<BankReconciliationList> {
    return this.db.run(
      async (tx) => {
        const account = await bankAccountOf(tx, auth, input.accountId, 'write');
        const lineIds = input.items.flatMap((i) => i.lineIds);
        const rows = await tx.$queryRaw<LineRow[]>`
          SELECT ${LINE} FROM bank_line_states s
           WHERE s.account_id = ${account.id}::uuid AND s.id = ANY(${lineIds}::uuid[])`;
        const lines = new Map(rows.map((r) => [r.id, r]));
        if (lines.size !== lineIds.length) throw new ProblemException('resource.not_found');
        await this.lock(
          tx,
          account,
          input.items.map((i) => i.resolution),
        );
        const ids: string[] = [];
        for (const [i, item] of input.items.entries()) {
          const chosen = item.lineIds.map((id) => lines.get(id)!);
          try {
            ids.push(await this.reconcileOne(tx, auth, client, account, chosen, item.resolution));
          } catch (error) {
            throw this.at(error, i);
          }
        }
        return { items: await this.views(tx, ids) };
      },
      { timeout: RECONCILE_TIMEOUT_MS },
    );
  }

  /**
   * As travas de todos os itens de uma vez, na ordem do financeiro (vendas → contas a pagar e a receber → transferências → saldos):
   * a segunda baixa do envio não pode esperar por um título já com o saldo travado.
   */
  private async lock(tx: TenantTransactionClient, account: BankAccountRow, resolutions: readonly Resolution[]) {
    const titleIds = resolutions.flatMap((r) => (r.kind === 'settlement' ? r.titles.map((t) => t.titleId) : []));
    if (titleIds.length) {
      await tx.$queryRaw`
        SELECT id FROM sales WHERE id IN (SELECT sale_id FROM finance_titles WHERE id = ANY(${titleIds}::uuid[])
          AND origin IN ('sale_invoice', 'sale_credit', 'refund', 'counter_pix', 'counter_transfer')) ORDER BY id FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM finance_titles WHERE id = ANY(${titleIds}::uuid[]) ORDER BY id FOR UPDATE`;
    }
    const transferIds = resolutions.flatMap((r) => (r.kind === 'deposit' ? [r.transferId] : []));
    if (transferIds.length) {
      await tx.$queryRaw`SELECT id FROM finance_transfers WHERE id = ANY(${transferIds}::uuid[]) ORDER BY id FOR UPDATE`;
    }
    const others = resolutions.flatMap((r) => (r.kind === 'transfer' ? [r.accountId] : []));
    const transit = transferIds.length
      ? await tx.financeAccount.findMany({
          where: { legalEntityId: account.legalEntityId, kind: 'transit' },
          select: { id: true },
        })
      : [];
    const accounts = [...new Set([account.id, ...others, ...transit.map((t) => t.id)])];
    await tx.$executeRaw`SELECT bank_lock_accounts(${accounts}::uuid[])`;
  }

  private async reconcileOne(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    account: BankAccountRow,
    lines: readonly LineRow[],
    resolution: Resolution,
  ): Promise<string> {
    if (lines.some((l) => l.reconciliation_id)) throw new ProblemException('finance.bank_line_reconciled');
    const movements = await this.movementsFor(tx, auth, client, account, lines[0]!, resolution);
    const reason = resolution.kind === 'ignored' ? resolution.reason : null;
    const note = resolution.kind === 'ignored' ? resolution.note : null;
    const lineIds = lines.map((l) => l.id);
    const id = await this.guarded(async () => {
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        SELECT bank_reconcile(${account.id}::uuid, ${resolution.kind}::text, ${lineIds}::uuid[], ${movements}::uuid[],
                              ${reason}::text, ${note}::text, ${auth.user.id}::uuid)::text AS id`;
      return row!.id;
    });
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: account.unitId,
        unitName: null,
        action: 'finance.bank_reconciled',
        entityType: 'bank_reconciliation',
        entityId: id,
        entityLabel: account.name,
        changes: {
          accountId: account.id,
          kind: resolution.kind,
          ignoreReason: reason,
          amount: centsToMoney(lines.reduce((sum, l) => sum + cents(l.amount), 0n)),
          lineIds,
          movementIds: movements,
        },
      },
      tx,
    );
    return id;
  }

  /** Registra o que ainda não existe no CRM, com a data e a conta do banco, e devolve os lançamentos a ligar. */
  private async movementsFor(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    account: BankAccountRow,
    line: LineRow,
    resolution: Resolution,
  ): Promise<string[]> {
    if (resolution.kind === 'match') return resolution.movementIds;
    if (resolution.kind === 'ignored' || resolution.kind === 'offset') return [];
    const on = dateOf(line.posted_on);
    const value = cents(line.amount);
    const amount = centsToMoney(abs(value));
    await this.assertAfterOpening(tx, account.id, on);

    if (resolution.kind === 'settlement') {
      const batch = await this.settlements.recordBatch(
        tx,
        auth,
        client,
        SettlementBatchCreateRequestSchema.parse({
          accountId: account.id,
          settledOn: on,
          lines: resolution.titles,
          adjustment: resolution.adjustment,
          reference: line.reference,
        }),
      );
      return this.movementIds(tx, account.id, { settlementBatchId: batch.id });
    }
    if (resolution.kind === 'entry') {
      const { unitId, categoryId, counterparty, description, documentNumber, competence } = resolution;
      const title = await this.titles.recordSettled(
        tx,
        auth,
        client,
        value > 0n ? 'receivable' : 'payable',
        FinanceTitleSettledCreateRequestSchema.parse({
          unitId,
          categoryId,
          counterparty,
          description,
          documentNumber,
          competence,
          amount,
          accountId: account.id,
          settledOn: on,
          // A linha do extrato já prova que o dinheiro saiu: a tarifa que se repete não é duplicidade.
          acknowledgeDuplicate: true,
        }),
      );
      const settled = await tx.financeSettlement.findFirstOrThrow({
        where: { titleId: title.id },
        select: { batchId: true },
      });
      return this.movementIds(tx, account.id, { settlementBatchId: settled.batchId });
    }
    if (resolution.kind === 'deposit') {
      const deposit = await tx.financeTransfer.findFirst({
        where: { id: resolution.transferId, kind: 'deposit', toAccountId: account.id },
        select: { id: true },
      });
      if (!deposit) throw fieldError('resolution.transferId', 'Selecione um depósito a caminho desta conta');
      if (value < 0n) throw new ProblemException('finance.reconciliation_mismatch');
      await this.settlements.receiveDeposit(tx, auth, client, deposit.id, {
        receivedAmount: amount,
        note: resolution.note,
        receivedOn: on,
      });
      return this.movementIds(tx, account.id, { transferId: deposit.id });
    }
    const transfer = await this.settlements.recordTransfer(tx, auth, client, {
      kind: 'transfer',
      fromAccountId: value > 0n ? resolution.accountId : account.id,
      toAccountId: value > 0n ? account.id : resolution.accountId,
      amount,
      note: resolution.note,
      movedOn: on,
    });
    return this.movementIds(tx, account.id, { transferId: transfer.id });
  }

  /** O que veio antes do saldo inicial já está nele: registrar de novo contaria o dinheiro duas vezes. */
  private async assertAfterOpening(tx: TenantTransactionClient, accountId: string, on: string): Promise<void> {
    const [opening] = await tx.$queryRaw<{ day: Date }[]>`
      SELECT o.opened_on AS day FROM bank_account_openings o
       WHERE o.account_id = ${accountId}::uuid AND o.opened_on > ${on}::date`;
    if (opening) {
      throw new ProblemException('finance.invalid_transition', {
        detail: `O lançamento é anterior ao saldo inicial da conta (${brDay(dateOf(opening.day))}): esse dinheiro já está no saldo.`,
      });
    }
  }

  private async movementIds(
    tx: TenantTransactionClient,
    accountId: string,
    by: { settlementBatchId: string } | { transferId: string },
  ): Promise<string[]> {
    const rows = await tx.financeMovement.findMany({
      where: { accountId, ...by, kind: { in: ['settlement', 'transfer_in', 'transfer_out'] } },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  private async guarded<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      const problem = REFUSALS[databaseCodeOf(error) ?? ''];
      if (problem) throw new ProblemException(problem);
      throw error;
    }
  }

  /** O erro de um item volta com a posição dele, para a tela mostrar no lugar certo. */
  private at(error: unknown, index: number): unknown {
    if (!(error instanceof ProblemException)) return error;
    const prefix = `items.${index}`;
    const inner = (path: string): string => {
      if (path.startsWith('resolution.')) return path;
      // Na transferência, as duas pontas viram "a outra conta", que é o que a pessoa escolhe.
      if (path === 'fromAccountId' || path === 'toAccountId') return 'resolution.accountId';
      return `resolution.${path.replace(/^lines(?=\.|$)/, 'titles')}`;
    };
    return new ProblemException(error.code, {
      ...(error.detail === undefined ? {} : { detail: error.detail }),
      errors: error.errors?.length
        ? error.errors.map((e) => ({ path: `${prefix}.${inner(e.path)}`, message: e.message }))
        : [{ path: prefix, message: error.detail ?? error.message }],
    });
  }

  // ---------------------------------------------------------------- consultar e desfazer

  async get(auth: RequestAuth, id: string): Promise<BankReconciliation> {
    return this.db.run(async (tx) => {
      await this.reconciliationOf(tx, auth, id);
      return (await this.views(tx, [id]))[0]!;
    });
  }

  /** As conciliações gravadas no mesmo envio (a mesma transação), para repetir a resposta pela chave de idempotência. */
  async sameRequest(auth: RequestAuth, id: string): Promise<BankReconciliationList> {
    return this.db.run(async (tx) => {
      await this.reconciliationOf(tx, auth, id);
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT r.id FROM bank_reconciliations o
          JOIN bank_reconciliations r ON r.account_id = o.account_id AND r.created_at = o.created_at AND r.created_by = o.created_by
         WHERE o.id = ${id}::uuid ORDER BY r.id`;
      return {
        items: await this.views(
          tx,
          rows.map((r) => r.id),
        ),
      };
    });
  }

  private async reconciliationOf(tx: TenantTransactionClient, auth: RequestAuth, id: string) {
    const row = await tx.bankReconciliation.findUnique({ where: { id } });
    const account = row
      ? await tx.financeAccount.findFirst({ where: { AND: [{ id: row.accountId }, readableBankAccounts(auth)] } })
      : null;
    if (!row || !account) throw new ProblemException('resource.not_found');
    return { row, account };
  }

  async undo(auth: RequestAuth, client: ClientInfo, id: string, reason: string): Promise<BankReconciliation> {
    return this.db.run(async (tx) => {
      const { row, account } = await this.reconciliationOf(tx, auth, id);
      if (!writesAccount(auth, account)) throw new ProblemException('access.forbidden');
      await this.guarded(
        () => tx.$executeRaw`SELECT bank_reconcile_undo(${id}::uuid, ${reason}::text, ${auth.user.id}::uuid)`,
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: account.unitId,
          unitName: null,
          action: 'finance.bank_reconciliation_undone',
          entityType: 'bank_reconciliation',
          entityId: id,
          entityLabel: account.name,
          changes: { accountId: account.id, kind: row.kind, reason },
        },
        tx,
      );
      return (await this.views(tx, [id]))[0]!;
    });
  }

  private async views(tx: TenantTransactionClient, ids: readonly string[]): Promise<BankReconciliation[]> {
    const rows = await tx.bankReconciliation.findMany({ where: { id: { in: [...ids] } } });
    const items = await tx.bankReconciliationItem.findMany({
      where: { reconciliationId: { in: [...ids] } },
      orderBy: { id: 'asc' },
    });
    const [lines, movements, names] = await Promise.all([
      tx.bankStatementLine.findMany({ where: { id: { in: items.flatMap((i) => i.lineId ?? []) } } }),
      tx.financeMovement.findMany({ where: { id: { in: items.flatMap((i) => i.movementId ?? []) } } }),
      userNames(
        tx,
        rows.flatMap((r) => [r.createdBy, r.undoneBy]),
      ),
    ]);
    const lineById = new Map(lines.map((l) => [l.id, l]));
    const movementById = new Map(movements.map((m) => [m.id, m]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const result: BankReconciliation[] = [];
    for (const id of ids) {
      const r = byId.get(id)!;
      const mine = items.filter((i) => i.reconciliationId === id);
      const undone = stampOf(names, r.undoneAt, r.undoneBy);
      result.push({
        id: r.id,
        accountId: r.accountId,
        kind: r.kind as BankReconciliationKind,
        ignoreReason: r.ignoreReason as BankIgnoreReason | null,
        note: r.note,
        lines: mine.flatMap((i) => {
          const l = i.lineId ? lineById.get(i.lineId) : undefined;
          return l ? [this.lineCore({ ...l, posted_on: l.postedOn })] : [];
        }),
        movements: await this.movementViews(
          tx,
          r.accountId,
          mine.flatMap((i) => {
            const m = i.movementId ? movementById.get(i.movementId) : undefined;
            if (!m) return [];
            return [
              {
                id: m.id,
                kind: m.kind as FinanceMovementKind,
                business_date: m.businessDate,
                // O valor da hora em que foi conciliado.
                amount: i.amount,
                payment_id: m.paymentId,
                refund_id: m.refundId,
                transfer_id: m.transferId,
                settlement_batch_id: m.settlementBatchId,
              },
            ];
          }),
        ),
        created: stampOf(names, r.createdAt, r.createdBy)!,
        undone: undone ? { ...undone, reason: r.undoReason ?? '' } : null,
      });
    }
    return result;
  }
}
