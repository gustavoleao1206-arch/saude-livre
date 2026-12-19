import { Injectable } from '@nestjs/common';
import {
  type AccountingLossPage,
  type AccountingLossQueryParsed,
  type AccountingLossReview,
  type AccountingLossReviewRequestSchema,
  type AccountingLossSituation,
  STOCK_LOSS_REASONS_WITHOUT_DISPOSAL,
  type StockDisposalDestination,
  type StockLossReason,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { databaseCodeOf } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, invalidCursor, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { attachmentsOf } from '../stock/stock-attachments.js';
import { dateColumn, dateOf, dateOrNull, stampOf, userNames } from '../stock/stock-views.js';
import { accountingPeriod, accountingScope, money, monthStart, nextMonth } from './accounting-scope.js';

type Num = { toFixed(d: number): string };
const NO_DISPOSAL: string[] = [...STOCK_LOSS_REASONS_WITHOUT_DISPOSAL];
const PENDING: AccountingLossSituation[] = ['no_disposal', 'missing_documents', 'to_review'];

/**
 * ADR-0056 §6 — a perda de vacina nasce indedutível e só passa a dedutível com o laudo da autoridade sanitária e a prova da
 * inutilização no descarte, conferidos aqui. A perda de transferência não passa por descarte e fica fora da lista.
 */
@Injectable()
export class AccountingLossesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly cursors: CursorCodec,
  ) {}

  async list(auth: RequestAuth, query: AccountingLossQueryParsed): Promise<AccountingLossPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('accounting_losses', owner, query.cursor) : null;
    if (after && !/^\d{4}-\d{2}-\d{2}$/.test(after.name)) throw invalidCursor();
    return this.db.run(async (tx) => {
      const period = await accountingPeriod(tx, auth.session.tenantId);
      const scope = await accountingScope(tx, query);
      const from = monthStart(query.month ?? period.startMonth);
      const until = query.month ? monthStart(nextMonth(query.month)) : null;
      const rows = await tx.$queryRaw<
        {
          id: string;
          occurred_on: Date;
          unit_id: string;
          unit_name: string;
          vaccine: string;
          lot: string;
          doses: number;
          amount: Num;
          reason: StockLossReason;
          situation: AccountingLossSituation;
          disposal_id: string | null;
          review_id: string | null;
          deductible: Num | null;
          nondeductible: Num | null;
        }[]
      >`
        WITH loss AS (
          SELECT v.id, x.occurred_on, v.unit_id, u.name AS unit_name, p.trade_name AS vaccine, l.lot_number AS lot,
                 -m.on_hand_delta AS doses, -v.amount AS amount, m.reason, d.id AS disposal_id, w.id AS review_id,
                 CASE
                   WHEN m.reason = ANY (${NO_DISPOSAL}::text[]) THEN 'not_applicable'
                   WHEN d.id IS NULL THEN 'no_disposal'
                   WHEN w.decision = 'deductible' THEN 'deductible'
                   WHEN w.decision = 'nondeductible' THEN 'kept_nondeductible'
                   WHEN (SELECT count(DISTINCT a.document_type) FROM stock_attachments a
                          WHERE a.tenant_id = d.tenant_id AND a.owner_type = 'disposal' AND a.owner_id = d.id
                            AND a.document_type IN ('sanitary_report', 'destruction_proof')) = 2 THEN 'to_review'
                   ELSE 'missing_documents' END AS situation
            FROM accounting_stock_values v
            JOIN stock_movements m ON m.tenant_id = v.tenant_id AND m.id = v.id
            JOIN units u ON u.tenant_id = v.tenant_id AND u.id = v.unit_id
            JOIN stock_lots l ON l.tenant_id = v.tenant_id AND l.id = v.lot_id
            JOIN vaccine_products p ON p.tenant_id = v.tenant_id AND p.id = v.product_id
           CROSS JOIN LATERAL (SELECT (v.recorded_at AT TIME ZONE v.timezone)::date AS occurred_on) x
            LEFT JOIN stock_disposal_items i ON i.tenant_id = v.tenant_id AND i.movement_id = v.id AND i.active
            LEFT JOIN stock_disposals d ON d.tenant_id = i.tenant_id AND d.id = i.disposal_id AND d.cancelled_at IS NULL
            LEFT JOIN LATERAL (
              SELECT r.id, r.decision FROM accounting_loss_reviews r
               WHERE r.tenant_id = d.tenant_id AND r.disposal_id = d.id ORDER BY r.reviewed_at DESC, r.id DESC LIMIT 1) w ON true
           WHERE v.kind = 'loss' AND v.legal_entity_id = ANY (${scope.ids}::uuid[]) AND x.occurred_on >= ${from}::date
             AND (${until}::date IS NULL OR x.occurred_on < ${until}::date)
        ), total AS (
          SELECT sum(s.amount) FILTER (WHERE s.situation = 'deductible') AS deductible,
                 sum(s.amount) FILTER (WHERE s.situation <> 'deductible') AS nondeductible
            FROM loss s
        ), page AS (
          SELECT s.* FROM loss s
           WHERE (${query.pending === 'true'} = false OR s.situation = ANY (${PENDING}::text[]))
             AND (${after?.name ?? null}::date IS NULL
               OR (s.occurred_on, s.id) < (${after?.name ?? null}::date, ${after?.id ?? null}::uuid))
           ORDER BY s.occurred_on DESC, s.id DESC
           LIMIT ${query.limit + 1}
        )
        SELECT p.*, t.deductible, t.nondeductible FROM total t LEFT JOIN page p ON true
         ORDER BY p.occurred_on DESC, p.id DESC`;
      const total = rows[0];
      const page = pageFrom(
        rows.filter((r) => r.id !== null),
        query.limit,
        (last) => this.cursors.encodeName('accounting_losses', owner, { name: dateOf(last.occurred_on), id: last.id }),
      );
      const disposals = await this.disposals(
        tx,
        page.items.flatMap((r) => (r.disposal_id ? [r.disposal_id] : [])),
      );
      const reviews = await this.reviews(
        tx,
        page.items.flatMap((r) => (r.review_id ? [r.review_id] : [])),
      );
      return {
        items: page.items.map((r) => {
          const disposal = r.disposal_id ? disposals.get(r.disposal_id) : undefined;
          return {
            movementId: r.id,
            occurredOn: dateOf(r.occurred_on),
            unit: { id: r.unit_id, name: r.unit_name },
            vaccineName: r.vaccine,
            lotNumber: r.lot,
            doses: r.doses,
            amount: money(r.amount),
            reason: r.reason,
            situation: r.situation,
            disposal: disposal
              ? { ...disposal, review: r.review_id ? (reviews.get(r.review_id) ?? null) : null }
              : null,
          };
        }),
        nextCursor: page.nextCursor,
        summary: { deductible: money(total?.deductible ?? null), nondeductible: money(total?.nondeductible ?? null) },
      };
    });
  }

  private async disposals(tx: TenantTransactionClient, ids: readonly string[]) {
    if (ids.length === 0) return new Map<string, never>();
    const unique = [...new Set(ids)];
    const rows = await tx.stockDisposal.findMany({ where: { id: { in: unique } } });
    const doses = await tx.$queryRaw<{ disposal_id: string; doses: number }[]>`
      SELECT i.disposal_id, (-sum(m.on_hand_delta))::int AS doses
        FROM stock_disposal_items i JOIN stock_movements m ON m.tenant_id = i.tenant_id AND m.id = i.movement_id
       WHERE i.disposal_id = ANY (${unique}::uuid[]) AND i.active GROUP BY i.disposal_id`;
    const files = await attachmentsOf(tx, 'disposal', unique);
    return new Map(
      rows.map((d) => [
        d.id,
        {
          id: d.id,
          disposedOn: dateOf(d.disposedOn),
          destination: d.destination as StockDisposalDestination,
          companyName: d.companyName,
          manifestNumber: d.manifestNumber,
          doses: doses.find((x) => x.disposal_id === d.id)!.doses,
          attachments: files.get(d.id) ?? [],
        },
      ]),
    );
  }

  private async reviews(
    tx: TenantTransactionClient,
    ids: readonly string[],
  ): Promise<Map<string, AccountingLossReview>> {
    if (ids.length === 0) return new Map();
    const rows = await tx.accountingLossReview.findMany({ where: { id: { in: [...new Set(ids)] } } });
    const names = await userNames(
      tx,
      rows.map((r) => r.reviewedBy),
    );
    return new Map(
      rows.map((r) => [
        r.id,
        {
          id: r.id,
          decision: r.decision as AccountingLossReview['decision'],
          reportNumber: r.reportNumber,
          reportOn: dateOrNull(r.reportOn),
          authority: r.authority,
          note: r.note,
          reviewed: stampOf(names, r.reviewedAt, r.reviewedBy)!,
        },
      ]),
    );
  }

  reviewOf(id: string): Promise<AccountingLossReview> {
    return this.db.run(async (tx) => (await this.reviews(tx, [id])).get(id)!);
  }

  /** A decisão vale para o descarte inteiro; a última vale, e as anteriores ficam no histórico. */
  review(
    auth: RequestAuth,
    client: ClientInfo,
    disposalId: string,
    input: z.output<typeof AccountingLossReviewRequestSchema>,
  ): Promise<AccountingLossReview> {
    return this.db.run(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS one FROM stock_disposals WHERE id = ${disposalId}::uuid FOR UPDATE`;
      const disposal = await tx.stockDisposal.findUnique({
        where: { id: disposalId },
        select: { cancelledAt: true, unitId: true },
      });
      if (!disposal) throw new ProblemException('resource.not_found');
      if (disposal.cancelledAt) throw new ProblemException('stock.disposal_cancelled');
      const kept = input.decision === 'deductible';
      let id: string;
      try {
        ({ id } = await tx.accountingLossReview.create({
          data: {
            tenantId: auth.session.tenantId,
            disposalId,
            decision: input.decision,
            reportNumber: kept ? input.reportNumber : null,
            reportOn: kept && input.reportOn ? dateColumn(input.reportOn) : null,
            authority: kept ? input.authority : null,
            note: input.note,
            reviewedAt: this.clock.now(),
            reviewedBy: auth.user.id,
          },
          select: { id: true },
        }));
      } catch (error) {
        if (databaseCodeOf(error) === 'accounting_loss_documents') {
          throw new ProblemException('accounting.loss_documents_missing');
        }
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: disposal.unitId,
          unitName: auth.units.find((u) => u.id === disposal.unitId)?.name ?? null,
          action: 'accounting.loss_reviewed',
          entityType: 'accounting_loss_review',
          entityId: id,
          entityLabel: null,
          changes: {
            disposalId,
            decision: input.decision,
            ...(kept ? { reportNumber: input.reportNumber, reportOn: input.reportOn } : {}),
          },
        },
        tx,
      );
      return (await this.reviews(tx, [id])).get(id)!;
    });
  }
}
