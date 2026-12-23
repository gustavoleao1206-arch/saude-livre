import { Injectable } from '@nestjs/common';
import {
  ACCOUNTING_CLOSING_ISSUES,
  ACCOUNTING_CLOSING_ITEMS,
  type AccountingClosing,
  type AccountingClosingCreateRequestSchema,
  type AccountingClosingIssue,
  type AccountingClosingIssueKey,
  type AccountingClosingOverview,
  type AccountingDocumentWaiver,
  FISCAL_ASSESSMENT_START,
  STOCK_LOSS_REASONS_WITHOUT_DISPOSAL,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { databaseCodeOf, isUniqueViolation, sqlStateOf } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { dateOf, stampOf, userNames } from '../stock/stock-views.js';
import {
  accountingPeriod,
  currentMonth,
  lockAccounting,
  money,
  monthOf,
  monthStart,
  nextMonth,
} from './accounting-scope.js';

type Num = { toFixed(d: number): string };
type CreateInput = z.output<typeof AccountingClosingCreateRequestSchema>;
/** O fechamento grava o mês inteiro de uma vez. */
const CLOSE_TIMEOUT_MS = 120_000;
const NO_DISPOSAL: string[] = [...STOCK_LOSS_REASONS_WITHOUT_DISPOSAL];

interface Findings {
  readonly issues: AccountingClosingIssue[];
  readonly waivers: string[];
}

/** ADR-0056 §7 — o fechamento do mês: o que impede, o que avisa, a dispensa de documento, fechar e reabrir. */
@Injectable()
export class AccountingClosingService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  overview(auth: RequestAuth): Promise<AccountingClosingOverview> {
    return this.db.run((tx) => this.read(tx, auth));
  }

  private async read(tx: TenantTransactionClient, auth: RequestAuth): Promise<AccountingClosingOverview> {
    const period = await accountingPeriod(tx, auth.session.tenantId);
    const found = await this.findings(tx, period.openMonth);
    const running = period.openMonth >= currentMonth(auth.units, this.clock.now());
    const blocked = found.issues.some((i) => i.severity === 'blocking');
    return {
      month: period.openMonth,
      state: running ? 'running' : blocked ? 'blocked' : 'ready',
      issues: found.issues,
      waivers: await this.waivers(tx, found.waivers),
      closings: await this.closings(tx),
    };
  }

  private async closings(tx: TenantTransactionClient): Promise<AccountingClosing[]> {
    const rows = await tx.accountingClosing.findMany({ orderBy: [{ month: 'desc' }, { closedAt: 'desc' }] });
    const names = await userNames(
      tx,
      rows.flatMap((r) => [r.closedBy, r.reopenedBy]),
    );
    const last = rows.find((r) => r.reopenedAt === null)?.id;
    return rows.map((r) => ({
      id: r.id,
      month: monthOf(r.month),
      closed: stampOf(names, r.closedAt, r.closedBy)!,
      note: r.note,
      entries: r.entries,
      warnings: r.warnings as unknown as AccountingClosing['warnings'],
      reopened: r.reopenedAt ? { ...stampOf(names, r.reopenedAt, r.reopenedBy)!, reason: r.reopenReason ?? '' } : null,
      canReopen: r.id === last,
    }));
  }

  private async waivers(tx: TenantTransactionClient, ids: readonly string[]): Promise<AccountingDocumentWaiver[]> {
    if (ids.length === 0) return [];
    const rows = await tx.accountingDocumentWaiver.findMany({
      where: { id: { in: [...ids] } },
      orderBy: { waivedAt: 'desc' },
    });
    const titles = new Map(
      (
        await tx.financeTitle.findMany({
          where: { id: { in: rows.map((r) => r.titleId) } },
          select: { id: true, description: true, amount: true },
        })
      ).map((t) => [t.id, t]),
    );
    const names = await userNames(
      tx,
      rows.map((r) => r.waivedBy),
    );
    return rows.map((r) => ({
      id: r.id,
      titleId: r.titleId,
      label: titles.get(r.titleId)!.description,
      amount: money(titles.get(r.titleId)!.amount),
      waived: { ...stampOf(names, r.waivedAt, r.waivedBy)!, reason: r.reason },
    }));
  }

  /**
   * As pendências do mês, numa consulta só: os lançamentos abertos são calculados uma vez. O caixa é conferido pelo total, sem
   * corte de mês: o pagamento da venda depois da meia-noite fica no dia do caixa no Financeiro e no dia do pagamento aqui.
   */
  private async findings(tx: TenantTransactionClient, month: string): Promise<Findings> {
    const from = monthStart(month);
    const until = monthStart(nextMonth(month));
    const today = this.clock.now().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const rows = await tx.$queryRaw<
      {
        key: AccountingClosingIssueKey | 'waiver';
        target: AccountingClosingIssue['items'][number]['target'];
        id: string | null;
        label: string;
        day: Date | null;
        amount: Num | null;
        total: Num | null;
        count: number;
      }[]
    >`
      WITH open AS MATERIALIZED (
        SELECT o.* FROM accounting_open_lines o
      ), line AS MATERIALIZED (
        SELECT o.*, a.system_key, e.trade_name AS cnpj_trade_name, e.corporate_name AS cnpj_name
          FROM open o
          JOIN accounting_accounts a ON a.id = o.account_id
          JOIN legal_entities e ON e.id = o.legal_entity_id
         WHERE o.posted_on < ${until}::date
      ), closed AS MATERIALIZED (
        SELECT l.rule, l.account_id, e.kind, e.source_id, l.amount
          FROM accounting_lines l
          JOIN accounting_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
          JOIN accounting_closings c ON c.tenant_id = e.tenant_id AND c.id = e.closing_id AND c.reopened_at IS NULL
      ), expense AS (
        SELECT t.id, t.description, t.amount, l.posted_on, w.id AS waiver_id
          FROM (SELECT l.source_id, min(l.posted_on) AS posted_on FROM line l
                 WHERE l.kind = 'title' GROUP BY l.source_id
                HAVING max(l.document) IS NULL
                   AND NOT coalesce(bool_or(l.system_key IN ('payroll_payable', 'taxes_payable')), false)) l
          JOIN finance_titles t ON t.id = l.source_id AND t.direction = 'payable' AND t.origin <> 'legacy'
           AND t.status <> 'cancelled'
          LEFT JOIN accounting_document_waivers w ON w.title_id = t.id AND w.revoked_at IS NULL
      ), receipt_line AS (
        SELECT x.*, coalesce(t.stock_receipt_id, noted.id, m.receipt_id, undone.receipt_id, ri.receipt_id, undone_item.receipt_id) AS receipt_id
          FROM (SELECT l.kind, l.source_id, l.amount, l.posted_on, l.description FROM line l WHERE l.system_key = 'goods_received'
                UNION ALL
                SELECT c.kind, c.source_id, c.amount, NULL, NULL FROM closed c
                  JOIN accounting_accounts a ON a.id = c.account_id AND a.system_key = 'goods_received') x
          LEFT JOIN finance_titles t ON t.id = x.source_id AND x.kind LIKE 'title%'
          LEFT JOIN nfe_documents n ON n.id = t.nfe_document_id
          LEFT JOIN stock_receipts noted ON noted.invoice_key = n.access_key AND noted.reversed_at IS NULL
          LEFT JOIN stock_movements m ON m.id = x.source_id AND x.kind = 'stock_movement'
          LEFT JOIN stock_movements undone ON undone.id = m.reverses_id
          LEFT JOIN consumable_movements s ON s.id = x.source_id AND x.kind = 'consumable_movement'
          LEFT JOIN consumable_movements back ON back.id = s.reverses_id
          LEFT JOIN consumable_receipt_items ri ON ri.id = s.receipt_item_id
          LEFT JOIN consumable_receipt_items undone_item ON undone_item.id = back.receipt_item_id
      ), finding AS (
        SELECT 'titles_to_review' AS key, 'title' AS target, t.id::text AS id, t.description AS label,
               accounting_title_date(t.competence_on, t.recurring_id IS NOT NULL, t.due_on, t.issued_on) AS day, t.amount
          FROM finance_titles t
         WHERE t.status = 'to_review'
           AND accounting_title_date(t.competence_on, t.recurring_id IS NOT NULL, t.due_on, t.issued_on) < ${until}::date
        UNION ALL
        SELECT 'unclassified', CASE WHEN c.id IS NULL THEN 'title' ELSE 'account' END, coalesce(c.id, l.source_id)::text,
               coalesce(c.name, min(l.description)) || ' · ' || coalesce(min(l.cnpj_trade_name), min(l.cnpj_name)), NULL, sum(l.amount)
          FROM line l
          LEFT JOIN finance_categories c ON l.rule = 'category:' || c.id
         WHERE l.system_key IN ('expense_unclassified', 'income_unclassified')
         GROUP BY c.id, c.name, coalesce(c.id, l.source_id), l.legal_entity_id
        HAVING sum(l.amount) <> 0
        UNION ALL
        SELECT 'missing_documents', 'title', e.id::text, e.description, e.posted_on, e.amount
          FROM expense e WHERE e.waiver_id IS NULL
        UNION ALL
        SELECT 'waiver', 'title', e.waiver_id::text, e.description, e.posted_on, e.amount
          FROM expense e WHERE e.waiver_id IS NOT NULL
        UNION ALL
        SELECT 'open_cash_sessions', 'cash_session', s.id::text, u.name || ' · ' || f.name, s.business_date, NULL
          FROM cash_sessions s
          JOIN units u ON u.id = s.unit_id
          JOIN finance_accounts f ON f.id = s.account_id
         WHERE s.status <> 'closed' AND s.business_date < ${until}::date
        UNION ALL
        SELECT 'cash_mismatch', 'none', f.id::text, f.name, NULL, x.ledger - x.cash
          FROM finance_accounts f
         CROSS JOIN LATERAL (SELECT
           coalesce((SELECT sum(o.amount) FROM open o WHERE o.rule = 'finance:' || f.id), 0)
             + coalesce((SELECT sum(c.amount) FROM closed c WHERE c.rule = 'finance:' || f.id), 0) AS ledger,
           coalesce((SELECT sum(m.amount) FROM finance_movements m WHERE m.account_id = f.id), 0) AS cash) x
         WHERE x.ledger <> x.cash
        UNION ALL
        SELECT 'sales_without_note', 'sale', s.id::text, 'Venda nº ' || s.number, min(r.recognized_on), -sum(l.amount)
          FROM line l
          JOIN sale_revenue_entries r ON r.id = l.source_id
          JOIN sales s ON s.id = r.sale_id
         WHERE l.kind = 'sale_revenue' AND l.rule LIKE 'revenue%' AND l.document IS NULL
         GROUP BY s.id, s.number
        HAVING sum(l.amount) <> 0
        UNION ALL
        SELECT 'doses_without_cost', 'none', m.id::text, p.trade_name || ' · lote ' || lot.lot_number || ' · ' || u.name, x.day, NULL
          FROM stock_movements m
          JOIN units u ON u.id = m.unit_id
          JOIN stock_lots lot ON lot.id = m.lot_id
          JOIN vaccine_products p ON p.id = lot.product_id
          LEFT JOIN vaccine_applications ap ON ap.stock_movement_id = m.id
          -- ADR-0068: o custo da correção do registro fica no dia dela, como nos fatos contábeis.
          LEFT JOIN vaccine_applications ao ON ao.id = ap.rectifies_id
         CROSS JOIN LATERAL (
           SELECT (coalesce(ao.reversed_at, ap.applied_at, m.recorded_at) AT TIME ZONE u.timezone)::date AS day) x
         WHERE m.kind IN ('consume', 'loss', 'adjust_out') AND ap.reversed_at IS NULL
           AND (coalesce(m.total_cost, 0) = 0 OR coalesce(m.uncosted_doses, 1) > 0)
           AND x.day >= ${from}::date AND x.day < ${until}::date
        UNION ALL
        SELECT 'purchases_to_match', CASE WHEN r.id IS NULL THEN 'none' ELSE 'receipt' END, r.id::text,
               CASE WHEN r.id IS NULL THEN coalesce(min(x.description), 'Compra de vacina')
                 ELSE 'Nota nº ' || r.invoice_number || ' · ' || s.corporate_name END, min(x.posted_on), sum(x.amount)
          FROM receipt_line x
          LEFT JOIN stock_receipts r ON r.id = x.receipt_id
          LEFT JOIN suppliers s ON s.id = r.supplier_id
         GROUP BY r.id, r.invoice_number, s.corporate_name, CASE WHEN r.id IS NULL THEN x.source_id END
        HAVING sum(x.amount) <> 0
        UNION ALL
        SELECT 'losses_without_report', CASE WHEN d.id IS NULL THEN 'none' ELSE 'disposal' END, d.id::text,
               min(l.description) || ' · ' || u.name, min(l.posted_on), sum(l.amount)
          FROM line l
          JOIN stock_movements m ON m.id = l.source_id AND m.kind = 'loss' AND coalesce(m.reason, '') <> ALL (${NO_DISPOSAL}::text[])
          JOIN units u ON u.id = m.unit_id
          LEFT JOIN stock_disposal_items i ON i.movement_id = m.id AND i.active
          LEFT JOIN stock_disposals d ON d.id = i.disposal_id AND d.cancelled_at IS NULL
         WHERE l.kind = 'stock_movement' AND l.rule = 'loss_nondeductible'
           AND NOT EXISTS (SELECT 1 FROM accounting_loss_reviews w WHERE w.disposal_id = d.id)
         GROUP BY d.id, u.name, CASE WHEN d.id IS NULL THEN m.id END
        HAVING sum(l.amount) <> 0
        UNION ALL
        SELECT 'cash_in_transit', 'none', f.id::text, f.name, NULL, sum(m.amount)
          FROM finance_accounts f
          JOIN finance_movements m ON m.account_id = f.id AND m.business_date < ${until}::date
         WHERE f.kind = 'transit'
         GROUP BY f.id, f.name
        HAVING sum(m.amount) <> 0
        UNION ALL
        -- A compra que ainda não virou bem.
        SELECT 'assets_to_register', 'title', t.id::text, t.description || ' · ' || t.counterparty_name, t.day, p.total - p.registered
          FROM fixed_asset_purchases p
         CROSS JOIN LATERAL (
           SELECT x.id, x.description, x.counterparty_name,
                  accounting_title_date(x.competence_on, x.recurring_id IS NOT NULL, x.due_on, x.issued_on) AS day
             FROM finance_titles x
            WHERE x.tenant_id = p.tenant_id AND (x.id = p.purchase_id OR x.group_id = p.purchase_id)
            ORDER BY x.status = 'cancelled', x.installment_number NULLS FIRST, x.id LIMIT 1) t
         WHERE p.total > p.registered AND t.day < ${until}::date
        UNION ALL
        -- O bem de uma compra que depois foi cancelada, mudou de categoria ou diminuiu.
        SELECT 'assets_over_purchase', 'none', p.purchase_id::text, b.label, b.day, p.registered - p.total
          FROM fixed_asset_purchases p
         CROSS JOIN LATERAL (
           SELECT string_agg(lpad(a.number::text, 4, '0') || ' · ' || a.name, ', ' ORDER BY a.number) AS label, min(a.acquired_on) AS day
             FROM fixed_assets a JOIN finance_titles x ON x.tenant_id = a.tenant_id AND x.id = a.title_id
            WHERE a.cancelled_at IS NULL AND a.tenant_id = p.tenant_id AND (x.id = p.purchase_id OR x.group_id = p.purchase_id)) b
         WHERE p.total < p.registered AND b.day < ${until}::date
        UNION ALL
        -- A despesa do caixa ou o ajuste de uma baixa numa categoria que depois foi ligada ao Imobilizado.
        SELECT 'assets_outside_purchases', 'account', l.source_id::text, l.description, l.posted_on, l.amount
          FROM line l
         WHERE l.system_key = 'fixed_assets' AND l.rule LIKE 'category:%' AND l.kind NOT IN ('title', 'opening')
        UNION ALL
        -- ADR-0059 §9: o que o banco mostrou e ninguém conferiu. O histórico do banco traz nomes: aqui vai só a conta.
        SELECT 'bank_unreconciled', 'bank_account', f.id::text,
               f.name || ' · ' || count(*) || CASE WHEN count(*) = 1 THEN ' lançamento' ELSE ' lançamentos' END,
               min(b.posted_on), sum(b.amount)
          FROM bank_line_states b
          JOIN finance_accounts f ON f.id = b.account_id
         WHERE b.status = 'pending' AND b.posted_on < ${until}::date
         GROUP BY f.id, f.name
        UNION ALL
        -- A conta em uso com algum dia do mês sem extrato, desde o saldo inicial e até ontem.
        SELECT 'bank_statement_missing', 'bank_account', f.id::text, f.name, lower(x.missing), NULL
          FROM finance_accounts f
          LEFT JOIN bank_account_openings o ON o.account_id = f.id
         CROSS JOIN LATERAL (SELECT greatest(${from}::date, o.opened_on) AS first, least(${until}::date, ${today}::date) AS last) d
         CROSS JOIN LATERAL (
           SELECT datemultirange(daterange(d.first, greatest(d.first, d.last)))
                    - coalesce(range_agg(daterange(i.period_start, i.period_end, '[]')), '{}'::datemultirange) AS missing
             FROM bank_statement_imports i WHERE i.account_id = f.id) x
         WHERE f.kind = 'bank' AND NOT isempty(x.missing)
           AND EXISTS (SELECT 1 FROM finance_movements m WHERE m.account_id = f.id AND m.business_date < ${until}::date)
           AND (f.status = 'active' OR EXISTS (SELECT 1 FROM finance_movements m
                 WHERE m.account_id = f.id AND m.business_date >= ${from}::date AND m.business_date < ${until}::date))
        UNION ALL
        SELECT 'tax_assessment_open', 'assessment', x.root, x.name, NULL, NULL
          FROM (SELECT left(e.cnpj, 8) AS root, min(e.corporate_name) AS name FROM legal_entities e GROUP BY 1) x
         WHERE ${from}::date >= ${monthStart(FISCAL_ASSESSMENT_START)}::date
           AND NOT EXISTS (SELECT 1 FROM fiscal_assessments a
                            WHERE a.company_root = x.root AND a.month = ${from}::date AND a.reopened_at IS NULL)
      ), ranked AS (
        SELECT f.*, row_number() OVER (PARTITION BY f.key ORDER BY f.day NULLS LAST, f.label, f.id) AS position,
               count(*) OVER (PARTITION BY f.key)::int AS count, sum(abs(f.amount)) OVER (PARTITION BY f.key) AS total
          FROM finding f
      )
      SELECT r.key, r.target, r.id, r.label, r.day, r.amount, r.total, r.count FROM ranked r
       WHERE r.position <= ${ACCOUNTING_CLOSING_ITEMS} OR r.key = 'waiver'
       ORDER BY r.key, r.position`;
    return {
      waivers: rows.filter((r) => r.key === 'waiver').map((r) => r.id!),
      issues: ACCOUNTING_CLOSING_ISSUES.flatMap(({ key, severity, label }) => {
        const items = rows.filter((r) => r.key === key);
        const [first] = items;
        if (!first) return [];
        return [
          {
            key,
            severity,
            label,
            count: first.count,
            amount: first.total ? money(first.total) : null,
            items: items.map((r) => ({
              target: r.target,
              id: r.id,
              label: r.label,
              on: r.day ? dateOf(r.day) : null,
              amount: r.amount ? money(r.amount) : null,
            })),
          },
        ];
      }),
    };
  }

  // ================================================================ fechar e reabrir

  /**
   * A conferência e a gravação leem a mesma fotografia (REPEATABLE READ): o que entrar no meio fica para o mês seguinte, e a
   * mudança que disputar com o fechamento devolve "confira de novo".
   */
  close(auth: RequestAuth, client: ClientInfo, input: CreateInput): Promise<AccountingClosingOverview> {
    return this.refusing(() =>
      this.db.run(
        async (tx) => {
          await lockAccounting(tx, auth.session.tenantId);
          const before = await this.read(tx, auth);
          if (input.month !== before.month || before.state !== 'ready') {
            throw new ProblemException('accounting.closing_blocked');
          }
          const warnings = before.issues.map((i) => ({ key: i.key, count: i.count }));
          const seen = new Set(input.acknowledged);
          if (seen.size !== warnings.length || warnings.some((w) => !seen.has(w.key))) {
            throw new ProblemException('accounting.closing_changed');
          }
          const [row] = await tx.$queryRaw<{ id: string }[]>`
          SELECT accounting_close(${monthStart(input.month)}::date, ${input.note}::text, ${JSON.stringify(warnings)}::jsonb,
                                  ${auth.user.id}::uuid) AS id`;
          const closing = await tx.accountingClosing.findUniqueOrThrow({ where: { id: row!.id } });
          await this.audit.record(
            {
              ...actorOf(auth, client),
              action: 'accounting.month_closed',
              entityType: 'accounting_closing',
              entityId: closing.id,
              entityLabel: input.month,
              changes: { month: input.month, entries: closing.entries, warnings },
            },
            tx,
          );
          return this.read(tx, auth);
        },
        { timeout: CLOSE_TIMEOUT_MS, isolationLevel: 'RepeatableRead' },
      ),
    );
  }

  reopen(auth: RequestAuth, client: ClientInfo, id: string, reason: string): Promise<AccountingClosingOverview> {
    return this.db.run(
      async (tx) => {
        await lockAccounting(tx, auth.session.tenantId);
        const closing = await tx.accountingClosing.findUnique({ where: { id } });
        if (!closing) throw new ProblemException('resource.not_found');
        await this.refusing(
          () => tx.$executeRaw`SELECT accounting_reopen(${id}::uuid, ${reason}::text, ${auth.user.id}::uuid)`,
        );
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'accounting.month_reopened',
            entityType: 'accounting_closing',
            entityId: id,
            entityLabel: monthOf(closing.month),
            changes: { month: monthOf(closing.month), reason },
          },
          tx,
        );
        return this.read(tx, auth);
      },
      { timeout: CLOSE_TIMEOUT_MS },
    );
  }

  private async refusing<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const code = databaseCodeOf(error);
      if (code === 'accounting_not_last') throw new ProblemException('accounting.closing_not_last');
      if (code === 'accounting_month_order' || code === 'accounting_unclassified') {
        throw new ProblemException('accounting.closing_blocked');
      }
      // Outra pessoa fechou o mês ou trocou o início enquanto este fechamento esperava.
      if (
        ['40001', '40P01'].includes(sqlStateOf(error) ?? '') ||
        isUniqueViolation(error, 'accounting_closings_month_key')
      ) {
        throw new ProblemException('accounting.closing_changed');
      }
      throw error;
    }
  }

  // ================================================================ dispensa de documento

  waive(
    auth: RequestAuth,
    client: ClientInfo,
    input: { titleId: string; reason: string },
  ): Promise<AccountingClosingOverview> {
    return this.db.run(async (tx) => {
      const title = await tx.financeTitle.findUnique({
        where: { id: input.titleId },
        select: { id: true, description: true, direction: true, status: true, origin: true },
      });
      if (!title) throw new ProblemException('resource.not_found');
      const [missing] = await tx.$queryRaw<{ one: number }[]>`
        SELECT 1 AS one FROM accounting_title_facts f
         WHERE f.kind = 'title' AND f.source_id = ${title.id}::uuid AND f.document IS NULL LIMIT 1`;
      if (!missing || title.direction !== 'payable' || title.status === 'cancelled' || title.origin === 'legacy') {
        throw new ProblemException('accounting.document_present');
      }
      let id: string;
      try {
        ({ id } = await tx.accountingDocumentWaiver.create({
          data: {
            tenantId: auth.session.tenantId,
            titleId: title.id,
            reason: input.reason,
            waivedAt: this.clock.now(),
            waivedBy: auth.user.id,
          },
          select: { id: true },
        }));
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('accounting.document_present');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'accounting.document_waived',
          entityType: 'accounting_document_waiver',
          entityId: id,
          entityLabel: null,
          changes: { titleId: title.id, reason: input.reason },
        },
        tx,
      );
      return this.read(tx, auth);
    });
  }

  /** Só enquanto o mês da despesa está aberto: o mês fechado guarda a dispensa que valeu nele. */
  revoke(auth: RequestAuth, client: ClientInfo, id: string): Promise<AccountingClosingOverview> {
    return this.db.run(async (tx) => {
      await lockAccounting(tx, auth.session.tenantId);
      const waiver = await tx.accountingDocumentWaiver.findFirst({ where: { id, revokedAt: null } });
      const [closed] = waiver
        ? await tx.$queryRaw<{ one: number }[]>`
            SELECT 1 AS one FROM accounting_entries e
              JOIN accounting_closings c ON c.tenant_id = e.tenant_id AND c.id = e.closing_id AND c.reopened_at IS NULL
             WHERE e.kind = 'title' AND e.source_id = ${waiver.titleId}::uuid LIMIT 1`
        : [];
      if (!waiver || closed) throw new ProblemException('resource.not_found');
      const { count } = await tx.accountingDocumentWaiver.updateMany({
        where: { id, revokedAt: null },
        data: { revokedAt: this.clock.now(), revokedBy: auth.user.id },
      });
      if (count === 0) throw new ProblemException('resource.not_found');
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'accounting.document_waiver_revoked',
          entityType: 'accounting_document_waiver',
          entityId: id,
          entityLabel: null,
          changes: { titleId: waiver.titleId },
        },
        tx,
      );
      return this.read(tx, auth);
    });
  }
}
