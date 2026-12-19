import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  ACCOUNTING_EXPORT_COLUMNS,
  ACCOUNTING_EXPORT_MAX_ROWS,
  ACCOUNTING_SECTION_LABELS,
  accountingExportFileName,
  type AccountingJournalExportQuery,
  type AccountingSection,
  centsToMoney,
  FISCAL_EXPORTS_PER_HOUR,
  formatCnpj,
  moneyToCents,
  pairAccountingLines,
} from '@sl/contracts';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { csvTable } from '../../core/export/csv.js';
import { buildXlsx, XLSX_MIME } from '../../core/export/xlsx-writer.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { UsageService } from '../../core/usage/usage.service.js';
import { dateOf } from '../stock/stock-views.js';
import { treeOrder } from './accounting-ledger.service.js';
import { accountingPeriod, accountingScope, ledgerUntil, monthStart, nextMonth } from './accounting-scope.js';

const STATEMENT_TIMEOUT = '30s';
const TRANSACTION_TIMEOUT_MS = 60_000;

interface JournalRow {
  readonly date: string;
  readonly debit: string;
  readonly credit: string;
  readonly amount: string;
  readonly description: string;
  readonly cnpj: string;
  readonly costCenter: string | null;
  readonly document: string | null;
}
interface LineRow {
  readonly entry: string;
  readonly posted_on: Date;
  readonly cnpj: string;
  readonly description: string;
  readonly document: string | null;
  readonly account_id: string;
  readonly code: string;
  readonly center: string | null;
  readonly amount: { toFixed(d: number): string };
}

/**
 * ADR-0056 §9 — o diário do mês em CSV ou Excel, no formato que os programas contábeis importam: um débito e um crédito por
 * linha. `fiscal.export`; divide o limite por hora com o pacote mensal.
 */
@Injectable()
export class AccountingExportService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly usage: UsageService,
  ) {}

  async export(
    auth: RequestAuth,
    client: ClientInfo,
    query: AccountingJournalExportQuery,
  ): Promise<{ fileName: string; contentType: string; data: Buffer }> {
    const scope = await this.db.run((tx) => accountingScope(tx, query));
    await this.consume(auth);
    const pack = await this.db.run(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`;
        const period = await accountingPeriod(tx, auth.session.tenantId);
        const lines = await tx.$queryRaw<LineRow[]>`
          SELECT l.kind || ':' || l.source_id || ':' || l.legal_entity_id AS entry, l.posted_on, e.cnpj, l.description, l.document,
                 a.id AS account_id, a.code,
                 CASE WHEN a.section IN ('asset', 'liability', 'equity') THEN NULL ELSE coalesce(c.name, u.name) END AS center,
                 l.amount
            FROM (${ledgerUntil(query.month, period)}) l
            JOIN legal_entities e ON e.tenant_id = l.tenant_id AND e.id = l.legal_entity_id
            JOIN accounting_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
            LEFT JOIN accounting_cost_centers c ON c.tenant_id = l.tenant_id AND c.id = l.cost_center_id
            LEFT JOIN units u ON u.tenant_id = l.tenant_id AND u.id = l.unit_id
           WHERE l.legal_entity_id = ANY (${scope.ids}::uuid[])
             AND l.posted_on >= ${monthStart(query.month)}::date
             AND l.posted_on < ${monthStart(nextMonth(query.month))}::date
           ORDER BY l.posted_on, e.cnpj, l.kind, l.source_id, (l.amount > 0) DESC, a.code, abs(l.amount) DESC, l.rule
           LIMIT ${ACCOUNTING_EXPORT_MAX_ROWS * 2 + 1}`;
        if (lines.length > ACCOUNTING_EXPORT_MAX_ROWS * 2) throw new ProblemException('accounting.export_too_large');
        return {
          provisional: query.month >= period.openMonth,
          rows: journalRows(lines),
          chart: query.format === 'xlsx' ? await this.chart(tx) : [],
        };
      },
      { timeout: TRANSACTION_TIMEOUT_MS, isolationLevel: 'RepeatableRead' },
    );
    if (pack.rows.length > ACCOUNTING_EXPORT_MAX_ROWS) throw new ProblemException('accounting.export_too_large');

    const data = query.format === 'csv' ? csvOf(pack.rows) : this.xlsxOf(pack.rows, pack.chart, auth);
    const head = scope.entities.find((e) => e.branch === 'matriz') ?? scope.entities[0]!;
    await this.audit.record({
      ...actorOf(auth, client),
      action: 'accounting.journal_exported',
      entityType: 'legal_entity',
      entityId: head.id,
      entityLabel: formatCnpj(head.cnpj),
      changes: {
        month: query.month,
        format: query.format,
        consolidated: query.company !== undefined,
        provisional: pack.provisional,
        rows: pack.rows.length,
        bytes: data.length,
        sha256: createHash('sha256').update(data).digest('hex'),
      },
    });
    return {
      fileName: accountingExportFileName(scope.owner, query.month, query.format, pack.provisional),
      contentType: query.format === 'csv' ? 'text/csv; charset=utf-8' : XLSX_MIME,
      data,
    };
  }

  private async chart(tx: TenantTransactionClient) {
    const accounts = await tx.accountingAccount.findMany({
      select: { id: true, parentId: true, code: true, name: true, section: true, postable: true, deductible: true },
    });
    return treeOrder(accounts).map(({ account }) => [
      account.code,
      account.name,
      account.postable ? 'Conta' : 'Grupo',
      ACCOUNTING_SECTION_LABELS[account.section as AccountingSection],
      !account.postable || ['asset', 'liability', 'equity', 'revenue', 'deduction'].includes(account.section)
        ? null
        : account.deductible
          ? 'Sim'
          : 'Não',
    ]);
  }

  private xlsxOf(rows: readonly JournalRow[], chart: (string | null)[][], auth: RequestAuth): Buffer {
    const widths = [12, 14, 14, 14, 60, 20, 24, 48];
    return buildXlsx(
      [
        {
          name: 'Diário',
          columns: ACCOUNTING_EXPORT_COLUMNS.map((header, i) => ({
            header,
            width: widths[i]!,
            type: header === 'Data' ? 'date' : header === 'Valor' ? 'money' : 'text',
          })),
          rows: rows.map(cellsOf),
        },
        {
          name: 'Plano de contas',
          columns: [
            { header: 'Código', width: 12 },
            { header: 'Conta', width: 50 },
            { header: 'Tipo', width: 10 },
            { header: 'Seção', width: 30 },
            { header: 'Dedutível', width: 12 },
          ],
          rows: chart,
        },
      ],
      { modifiedAt: this.clock.now(), timeZone: auth.units[0]?.timezone ?? 'America/Maceio' },
    );
  }

  private async consume(auth: RequestAuth): Promise<void> {
    const check = await this.db.run((tx) =>
      this.usage.consume(tx, { tenantId: auth.session.tenantId, userId: auth.user.id }, 'fiscal_export', [
        { windowHours: 1, max: FISCAL_EXPORTS_PER_HOUR },
      ]),
    );
    if (!check.allowed) {
      throw new ProblemException('fiscal.export_limit_reached', { retryAfterSeconds: check.retryAfterSeconds });
    }
  }
}

/** Um débito e um crédito por linha. O par com a mesma conta e o mesmo centro (a sangria) não muda nada e sai do arquivo. */
function journalRows(lines: readonly LineRow[]): JournalRow[] {
  const rows: JournalRow[] = [];
  for (let start = 0; start < lines.length;) {
    const head = lines[start]!;
    let end = start;
    while (lines[end]?.entry === head.entry) end += 1;
    const entry = lines.slice(start, end).map((line) => ({ line, amount: moneyToCents(line.amount.toFixed(2)) }));
    for (const { debit, credit, amount } of pairAccountingLines(entry)) {
      if (debit.line.account_id === credit.line.account_id && debit.line.center === credit.line.center) continue;
      rows.push({
        date: dateOf(head.posted_on),
        debit: debit.line.code,
        credit: credit.line.code,
        amount: centsToMoney(amount),
        description: head.description,
        cnpj: formatCnpj(head.cnpj),
        costCenter: debit.line.center ?? credit.line.center,
        document: head.document,
      });
    }
    start = end;
  }
  return rows;
}

const csvOf = (rows: readonly JournalRow[]): Buffer =>
  Buffer.from(
    csvTable(
      ACCOUNTING_EXPORT_COLUMNS.map((label, i) => ({
        label,
        kind: label === 'Valor' ? ('money' as const) : ('text' as const),
        // Data no formato brasileiro: é o que os programas contábeis importam.
        value: (r: JournalRow) => (i === 0 ? r.date.split('-').reverse().join('/') : cellsOf(r)[i]!),
      })),
      rows,
    ),
    'utf8',
  );

const cellsOf = (r: JournalRow): (string | null)[] => [
  r.date,
  r.debit,
  r.credit,
  r.amount,
  r.description,
  r.cnpj,
  r.costCenter,
  r.document,
];
