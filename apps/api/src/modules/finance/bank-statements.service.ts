import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  BANK_STATEMENT_FILE_PROBLEM_LABELS,
  BANK_STATEMENT_GAP_MESSAGE,
  type BankReconciliationAccount,
  type BankStatementFile,
  type BankStatementImport,
  type BankStatementImportPage,
  type BankStatementListQueryParsed,
  bankStatementMismatch,
  type BankStatementUploaded,
  centsToMoney,
  joinBankStatements,
  moneyToCents,
  newBankLines,
  readBankStatement,
  statementGaps,
} from '@sl/contracts';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { dateOf, stampOf, userNames } from '../stock/stock-views.js';
import {
  type BankAccountRow,
  bankAccountOf,
  readableBankAccounts,
  readsNetwork,
  writesAccount,
} from './bank-access.js';

type Num = { toFixed(d: number): string };
const m2 = (v: Num | null): string => v?.toFixed(2) ?? '0.00';
const dateColumn = (day: string): Date => new Date(`${day}T00:00:00Z`);
const INSERT_CHUNK = 1000;
/** Um extrato de 5.000 lançamentos, comparado com os que já existem. */
const UPLOAD_TIMEOUT_MS = 60_000;

/** ADR-0059 §2 e §5 — o extrato enviado, as contas e a comparação dos saldos. */
@Injectable()
export class BankStatementsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  // ---------------------------------------------------------------- envio

  async store(auth: RequestAuth, client: ClientInfo, accountId: string, file: unknown): Promise<BankStatementUploaded> {
    const refused = (detail: string) => new ProblemException('finance.bank_statement_invalid', { detail });
    if (!Buffer.isBuffer(file) || file.length === 0) throw refused(BANK_STATEMENT_FILE_PROBLEM_LABELS.not_ofx);
    const tenantId = auth.session.tenantId;
    return this.db.run(
      async (tx) => {
        const account = await bankAccountOf(tx, auth, accountId, 'write');
        const read = readBankStatement(file);
        if (!read.ok) throw refused(BANK_STATEMENT_FILE_PROBLEM_LABELS[read.problem]);
        const statement = this.statementFor(account, read.statements);
        // Dois envios ao mesmo tempo: o segundo espera e encontra os lançamentos do primeiro.
        await tx.$executeRaw`SELECT bank_lock_accounts(ARRAY[${account.id}::uuid])`;
        const fileHash = createHash('sha256').update(file).digest('hex');
        const same = await tx.bankStatementImport.findFirst({
          where: { accountId: account.id, fileHash },
          select: { id: true },
        });
        if (same) return { ...(await this.importView(tx, auth, same.id)), created: false };

        // Lançamento futuro ainda não é dinheiro andando, e o extrato não cobre dia que não chegou.
        const today = this.clock.now().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        if (statement.periodStart > today) throw refused('O período do extrato ainda não começou.');
        const lines = statement.lines.filter((l) => l.postedOn <= today);
        const periodEnd = statement.periodEnd > today ? today : statement.periodEnd;
        const known = await tx.bankStatementLine.findMany({
          where: {
            accountId: account.id,
            postedOn: { gte: dateColumn(statement.periodStart), lte: dateColumn(periodEnd) },
          },
          select: { fitId: true, postedOn: true, amount: true, memo: true },
          orderBy: { id: 'asc' },
        });
        const added = newBankLines(
          known.map((l) => ({ ...l, postedOn: dateOf(l.postedOn), cents: moneyToCents(m2(l.amount)) })),
          lines,
        );
        const row = await tx.bankStatementImport.create({
          data: {
            tenantId,
            accountId: account.id,
            fileHash,
            periodStart: dateColumn(statement.periodStart),
            periodEnd: dateColumn(periodEnd),
            lineCount: lines.length,
            addedCount: added.length,
            balance: statement.balance ? centsToMoney(statement.balance.cents) : null,
            balanceOn: statement.balance ? dateColumn(statement.balance.on) : null,
            importedBy: auth.user.id,
          },
          select: { id: true },
        });
        for (let at = 0; at < added.length; at += INSERT_CHUNK) {
          await tx.bankStatementLine.createMany({
            data: added.slice(at, at + INSERT_CHUNK).map((position) => {
              const line = lines[position]!;
              return {
                tenantId,
                importId: row.id,
                accountId: account.id,
                position,
                postedOn: dateColumn(line.postedOn),
                amount: centsToMoney(line.cents),
                fitId: line.fitId,
                type: line.type,
                memo: line.memo,
                reference: line.reference,
              };
            }),
          });
        }
        await this.audit.record(
          {
            ...actorOf(auth, client),
            unitId: account.unitId,
            unitName: null,
            action: 'finance.bank_statement_imported',
            entityType: 'finance_account',
            entityId: account.id,
            entityLabel: account.name,
            changes: {
              importId: row.id,
              periodStart: statement.periodStart,
              periodEnd,
              lines: lines.length,
              added: added.length,
            },
          },
          tx,
        );
        return { ...(await this.importView(tx, auth, row.id)), created: true };
      },
      { timeout: UPLOAD_TIMEOUT_MS },
    );
  }

  private statementFor(account: BankAccountRow, statements: readonly BankStatementFile[]): BankStatementFile {
    if (!account.bankCode || !account.accountNumber) {
      throw new ProblemException('finance.bank_statement_other_account', {
        detail: 'Complete o banco, a agência e o número desta conta em Contas antes de enviar o extrato.',
      });
    }
    const problems = statements.map((s) => bankStatementMismatch(s, account));
    const ours = statements.filter((_, i) => problems[i] === null);
    if (ours.length === 0) {
      throw new ProblemException('finance.bank_statement_other_account', {
        detail: problems.includes('account')
          ? 'A agência ou o número da conta no arquivo é diferente do cadastro.'
          : 'O arquivo é de outro banco.',
      });
    }
    const statement = joinBankStatements(ours);
    if (!statement) {
      throw new ProblemException('finance.bank_statement_invalid', { detail: BANK_STATEMENT_GAP_MESSAGE });
    }
    return statement;
  }

  // ---------------------------------------------------------------- extratos enviados

  private async importViews(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    ids: readonly string[],
  ): Promise<BankStatementImport[]> {
    if (ids.length === 0) return [];
    const rows = await tx.bankStatementImport.findMany({ where: { id: { in: [...ids] } } });
    const [names, before] = await Promise.all([
      userNames(
        tx,
        rows.map((r) => r.importedBy),
      ),
      tx.$queryRaw<{ id: string; count: number }[]>`
        SELECT l.import_id AS id, count(*)::int AS count
          FROM bank_statement_lines l
          JOIN bank_account_openings o ON o.account_id = l.account_id AND l.posted_on <= o.opened_on
         WHERE l.import_id = ANY(${[...ids]}::uuid[]) GROUP BY 1`,
    ]);
    const network = readsNetwork(auth);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.flatMap((id) => {
      const r = byId.get(id);
      if (!r) return [];
      return [
        {
          id: r.id,
          accountId: r.accountId,
          periodStart: dateOf(r.periodStart),
          periodEnd: dateOf(r.periodEnd),
          lines: r.lineCount,
          added: r.addedCount,
          beforeOpening: before.find((b) => b.id === r.id)?.count ?? 0,
          balance: network && r.balance && r.balanceOn ? { amount: m2(r.balance), on: dateOf(r.balanceOn) } : null,
          imported: stampOf(names, r.importedAt, r.importedBy)!,
        },
      ];
    });
  }

  private async importView(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<BankStatementImport> {
    const [view] = await this.importViews(tx, auth, [id]);
    return view!;
  }

  async list(auth: RequestAuth, query: BankStatementListQueryParsed): Promise<BankStatementImportPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('bank_statements', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const account = await bankAccountOf(tx, auth, query.accountId);
      const rows = await tx.bankStatementImport.findMany({
        where: { accountId: account.id, ...(after ? { id: { lt: after.id } } : {}) },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
        select: { id: true },
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('bank_statements', owner, { name: last.id, id: last.id }),
      );
      return {
        items: await this.importViews(
          tx,
          auth,
          page.items.map((r) => r.id),
        ),
        nextCursor: page.nextCursor,
      };
    });
  }

  // ---------------------------------------------------------------- contas e saldo

  async accounts(auth: RequestAuth): Promise<{ items: BankReconciliationAccount[] }> {
    return this.db.run(async (tx) => {
      const accounts = await tx.financeAccount.findMany({
        where: readableBankAccounts(auth),
        orderBy: [{ status: 'asc' }, { nameKey: 'asc' }, { id: 'asc' }],
      });
      if (accounts.length === 0) return { items: [] };
      const ids = accounts.map((a) => a.id);
      const network = readsNetwork(auth);
      const [entities, units, pending, missing, imports, openings, balances] = await Promise.all([
        tx.legalEntity.findMany({
          where: { id: { in: accounts.map((a) => a.legalEntityId) } },
          select: { id: true, tradeName: true, corporateName: true },
        }),
        tx.unit.findMany({
          where: { id: { in: accounts.flatMap((a) => (a.unitId ? [a.unitId] : [])) } },
          select: { id: true, name: true },
        }),
        tx.$queryRaw<{ account_id: string; count: number; inflow: Num | null; outflow: Num | null }[]>`
          SELECT s.account_id, count(*)::int AS count, sum(s.amount) FILTER (WHERE s.amount > 0) AS inflow,
                 -sum(s.amount) FILTER (WHERE s.amount < 0) AS outflow
            FROM bank_line_states s WHERE s.account_id = ANY(${ids}::uuid[]) AND s.status = 'pending' GROUP BY 1`,
        tx.$queryRaw<{ account_id: string; count: number; total: Num }[]>`
          SELECT x.account_id, count(*)::int AS count, sum(x.amount) AS total
            FROM (SELECT p.account_id, p.movement_id, sum(p.amount) AS amount
                    FROM bank_movement_parts p WHERE p.account_id = ANY(${ids}::uuid[])
                   GROUP BY 1, 2 HAVING sum(p.amount) <> 0) x
            JOIN finance_movements m ON m.id = x.movement_id
           WHERE NOT EXISTS (SELECT 1 FROM bank_reconciliation_items i WHERE i.movement_id = x.movement_id AND i.active)
             AND EXISTS (SELECT 1 FROM bank_statement_imports s WHERE s.account_id = x.account_id
                          AND m.business_date BETWEEN s.period_start AND s.period_end)
           GROUP BY 1`,
        tx.bankStatementImport.findMany({
          where: { accountId: { in: ids } },
          select: { accountId: true, periodStart: true, periodEnd: true, importedAt: true, importedBy: true },
          orderBy: { id: 'asc' },
        }),
        tx.$queryRaw<{ account_id: string; day: Date }[]>`
          SELECT o.account_id, o.opened_on AS day FROM bank_account_openings o WHERE o.account_id = ANY(${ids}::uuid[])`,
        network ? this.balances(tx, ids) : [],
      ]);
      const names = await userNames(
        tx,
        imports.map((i) => i.importedBy),
      );
      return {
        items: accounts.map((a) => {
          const entity = entities.find((e) => e.id === a.legalEntityId)!;
          const unit = units.find((u) => u.id === a.unitId);
          const mine = imports.filter((i) => i.accountId === a.id);
          const periods = mine.map((i) => ({ from: dateOf(i.periodStart), to: dateOf(i.periodEnd) }));
          const last = mine.at(-1);
          const wait = pending.find((p) => p.account_id === a.id);
          const alone = missing.find((x) => x.account_id === a.id);
          const balance = balances.find((b) => b.account_id === a.id);
          const opening = openings.find((o) => o.account_id === a.id);
          return {
            id: a.id,
            name: a.name,
            legalEntity: { id: entity.id, name: entity.tradeName ?? entity.corporateName },
            unit: unit ?? null,
            bankCode: a.bankCode,
            branch: a.branch,
            accountNumber: a.accountNumber,
            status: a.status as 'active' | 'inactive',
            openedOn: opening ? dateOf(opening.day) : null,
            canWrite: writesAccount(auth, a),
            pending: {
              count: wait?.count ?? 0,
              inflow: m2(wait?.inflow ?? null),
              outflow: m2(wait?.outflow ?? null),
            },
            missingInBank: { count: alone?.count ?? 0, total: m2(alone?.total ?? null) },
            lastImport: last ? stampOf(names, last.importedAt, last.importedBy) : null,
            coverage: periods.length
              ? {
                  from: periods.map((p) => p.from).sort()[0]!,
                  to: periods
                    .map((p) => p.to)
                    .sort()
                    .at(-1)!,
                  gaps: statementGaps(periods),
                }
              : null,
            balance: balance
              ? {
                  on: dateOf(balance.day),
                  bank: m2(balance.bank),
                  crm: m2(balance.crm),
                  difference: m2(balance.difference),
                  pendingLines: m2(balance.pending),
                  ignoredLines: m2(balance.ignored),
                  missingInBank: m2(balance.missing),
                  otherDates: m2(balance.other_dates),
                  unexplained: m2(balance.unexplained),
                }
              : null,
          };
        }),
      };
    });
  }

  /**
   * O saldo do banco mais novo que se aproveita (dentro do período do próprio extrato e não antes do saldo inicial), o do CRM no
   * mesmo dia e as partes da diferença (ADR-0059 §5).
   */
  private balances(tx: TenantTransactionClient, ids: string[]) {
    return tx.$queryRaw<
      {
        account_id: string;
        day: Date;
        bank: Num;
        crm: Num;
        difference: Num;
        pending: Num;
        ignored: Num;
        missing: Num;
        other_dates: Num;
        unexplained: Num;
      }[]
    >`
      WITH known AS (
        SELECT DISTINCT ON (s.account_id) s.account_id, s.balance AS bank, s.balance_on AS day
          FROM bank_statement_imports s
          LEFT JOIN bank_account_openings o ON o.account_id = s.account_id
         WHERE s.account_id = ANY(${ids}::uuid[]) AND s.balance_on BETWEEN s.period_start AND s.period_end
           AND s.balance_on >= coalesce(o.opened_on, s.balance_on)
         ORDER BY s.account_id, s.balance_on DESC, s.id DESC
      ), part AS (
        SELECT k.*,
               coalesce((SELECT sum(m.amount) FROM finance_movements m
                          WHERE m.account_id = k.account_id AND m.business_date <= k.day), 0) AS crm,
               l.pending, l.ignored, l.reconciled, c.matched, c.alone
          FROM known k
         CROSS JOIN LATERAL (
           SELECT coalesce(sum(s.amount) FILTER (WHERE s.status = 'pending'), 0) AS pending,
                  coalesce(sum(s.amount) FILTER (WHERE s.status = 'ignored' AND NOT s.before_opening), 0) AS ignored,
                  coalesce(sum(s.amount) FILTER (WHERE s.status = 'reconciled'), 0) AS reconciled
             FROM bank_line_states s WHERE s.account_id = k.account_id AND s.posted_on <= k.day) l
         CROSS JOIN LATERAL (
           SELECT coalesce(sum(p.amount) FILTER (WHERE i.id IS NOT NULL), 0) AS matched,
                  coalesce(sum(p.amount) FILTER (WHERE i.id IS NULL), 0) AS alone
             FROM bank_movement_parts p
             LEFT JOIN bank_reconciliation_items i ON i.movement_id = p.movement_id AND i.active
            WHERE p.account_id = k.account_id AND p.business_date <= k.day) c
      )
      SELECT x.account_id, x.day, x.bank, x.crm, x.bank - x.crm AS difference, x.pending, x.ignored, -x.alone AS missing,
             x.reconciled - x.matched AS other_dates,
             x.bank - x.crm - x.pending - x.ignored + x.alone - (x.reconciled - x.matched) AS unexplained
        FROM part x`;
  }
}
