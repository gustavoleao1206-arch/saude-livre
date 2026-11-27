import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  moneyToCents,
  PAYMENT_METHOD_LABELS,
  type PaymentMethod,
  type SalesAlert,
  type SalesAlertList,
  type SalesSummary,
  type SalesSummaryQuerySchema,
} from '@sl/contracts';
import type { z } from 'zod';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { unitToday } from '../cash/cash.service.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { packageAlerts } from './sale-packages.js';
import { unitDayRange } from './sales.service.js';

export type SalesSummaryQueryParsed = z.output<typeof SalesSummaryQuerySchema>;

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
const DAY_MS = 86_400_000;
const MAX_SPAN_DAYS = 366;
const money = (text: string | null): string => centsToMoney(moneyToCents(text ?? '0'));
const brDate = (d: Date): string => d.toISOString().slice(0, 10).split('-').reverse().join('/');
const brMoney = (text: string): string => `R$ ${text.replace('.', ',')}`;

interface Row {
  key: string;
  count: number;
  total: string | null;
}
interface RefundRow {
  key: string;
  refunded: string | null;
}
const APPROVER_GROUPS = new Set(['operator', 'method', 'cancellations', 'cash_differences']);

/**
 * Resumo de vendas e alertas da 4a (2.1.19, 2.1.21; decisão 21). O vendido conta pela data da
 * confirmação; o recebido (por operador e por forma), pela data do dinheiro, e só para `sales.approve`
 * — sem a sessão ainda não fechada da própria pessoa (contagem cega, S1). Sem `sales.approve`, o
 * vendido mostra só as vendas de que a pessoa é autora.
 */
@Injectable()
export class SalesReportsService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
  ) {}

  private assertUnit(auth: RequestAuth, unitId: string): void {
    if (!unitsWith(auth.grants, auth.units, 'sales.read').includes(unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você vende');
    }
  }

  async summary(auth: RequestAuth, query: SalesSummaryQueryParsed): Promise<SalesSummary> {
    this.assertUnit(auth, query.unitId);
    const approver = hasAt(auth.grants, query.unitId, 'sales.approve');
    if (APPROVER_GROUPS.has(query.groupBy) && !approver) throw new ProblemException('access.forbidden');
    if (query.to < query.from) throw fieldError('to', 'O fim do período vem depois do início');
    const span = (Date.parse(`${query.to}T00:00:00Z`) - Date.parse(`${query.from}T00:00:00Z`)) / DAY_MS + 1;
    if (span > MAX_SPAN_DAYS) throw fieldError('from', `Consulte até ${String(MAX_SPAN_DAYS)} dias por vez`);
    const me = auth.user.id;
    const unitId = query.unitId;
    return this.db.run(async (tx) => {
      const tz = auth.units.find((u) => u.id === unitId)?.timezone ?? 'America/Sao_Paulo';
      const range = await unitDayRange(tx, auth, unitId, query.from, query.to);
      let rows: Row[];
      let labels: Map<string, string>;
      let refunds: Map<string, string> | null = null;
      const userLabels = async (ids: string[]) =>
        new Map(
          (await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((u) => [
            u.id,
            u.name,
          ]),
        );
      if (query.groupBy === 'cancellations') {
        // Cancelamento aprovado (o valor dos itens do pedido) e venda cancelada sem pagamento (o total
        // original dos itens), por quem pediu ou cancelou (revisão da 4a, N7).
        rows = await tx.$queryRaw<Row[]>`
          SELECT x.key, count(*)::int AS count, sum(x.amount)::text AS total FROM (
            SELECT q.requested_by::text AS key,
                   (SELECT coalesce(sum((e->>'amount')::numeric), 0) FROM jsonb_array_elements(q.items) e) AS amount
              FROM sale_requests q
             WHERE q.unit_id = ${unitId}::uuid AND q.kind = 'cancellation' AND q.status = 'approved'
               AND q.decided_at >= ${range.gte} AND q.decided_at < ${range.lt}
            UNION ALL
            SELECT s.cancelled_by::text,
                   (SELECT coalesce(sum(i.list_price * i.quantity - i.discount_amount), 0) FROM sale_items i
                     WHERE i.sale_id = s.id)
              FROM sales s
             WHERE s.unit_id = ${unitId}::uuid AND s.status = 'cancelled'
               AND s.cancelled_at >= ${range.gte} AND s.cancelled_at < ${range.lt}
               AND NOT EXISTS (SELECT 1 FROM sale_requests q
                                WHERE q.sale_id = s.id AND q.kind = 'cancellation' AND q.status = 'approved')
          ) x
          GROUP BY 1 ORDER BY 3 DESC`;
        labels = await userLabels(rows.map((r) => r.key));
      } else if (query.groupBy === 'cash_differences') {
        // Sessões fechadas com diferença no período, por operador (falta negativa, sobra positiva).
        rows = await tx.$queryRaw<Row[]>`
          SELECT c.operator_id::text AS key, count(*)::int AS count, sum(c.difference)::text AS total
            FROM cash_sessions c
           WHERE c.unit_id = ${unitId}::uuid AND c.status = 'closed' AND c.difference <> 0
             AND c.business_date BETWEEN ${query.from}::date AND ${query.to}::date
           GROUP BY 1 ORDER BY 3`;
        labels = await userLabels(rows.map((r) => r.key));
      } else if (query.groupBy === 'day' || query.groupBy === 'item') {
        rows =
          query.groupBy === 'day'
            ? await tx.$queryRaw<Row[]>`
                SELECT to_char((s.confirmed_at AT TIME ZONE ${tz})::date, 'YYYY-MM-DD') AS key,
                       count(*)::int AS count, sum(s.total)::text AS total
                  FROM sales s
                 WHERE s.unit_id = ${unitId}::uuid AND s.status = 'confirmed'
                   AND s.confirmed_at >= ${range.gte} AND s.confirmed_at < ${range.lt}
                   AND (${approver} OR ${me}::uuid = ANY (s.author_ids))
                 GROUP BY 1 ORDER BY 1`
            : await tx.$queryRaw<Row[]>`
                SELECT coalesce(i.vaccine_id, i.service_id)::text AS key,
                       sum(i.quantity - i.cancelled_quantity)::int AS count, sum(i.total)::text AS total
                  FROM sale_items i JOIN sales s ON s.id = i.sale_id
                 WHERE s.unit_id = ${unitId}::uuid AND s.status = 'confirmed'
                   AND s.confirmed_at >= ${range.gte} AND s.confirmed_at < ${range.lt}
                   AND i.quantity > i.cancelled_quantity
                   AND (${approver} OR ${me}::uuid = ANY (s.author_ids))
                 GROUP BY 1 ORDER BY 3 DESC`;
        if (query.groupBy === 'day') {
          labels = new Map(rows.map((r) => [r.key, brDate(new Date(`${r.key}T00:00:00Z`))]));
        } else {
          const ids = rows.map((r) => r.key);
          const [vaccines, services] = await Promise.all([
            tx.vaccine.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
            tx.saleService.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
          ]);
          labels = new Map([...vaccines, ...services].map((x) => [x.id, x.name]));
        }
      } else {
        // Recebido pela data do dinheiro; nunca a sessão não fechada de quem consulta.
        rows =
          query.groupBy === 'operator'
            ? await tx.$queryRaw<Row[]>`
                SELECT p.received_by::text AS key, count(*)::int AS count, sum(p.amount)::text AS total
                  FROM sale_payments p JOIN cash_sessions c ON c.id = p.session_id
                 WHERE p.unit_id = ${unitId}::uuid AND p.corrected_at IS NULL
                   AND p.business_date BETWEEN ${query.from}::date AND ${query.to}::date
                   AND NOT (c.operator_id = ${me}::uuid AND c.status <> 'closed')
                 GROUP BY 1 ORDER BY 3 DESC`
            : await tx.$queryRaw<Row[]>`
                SELECT p.method AS key, count(*)::int AS count, sum(p.amount)::text AS total
                  FROM sale_payments p JOIN cash_sessions c ON c.id = p.session_id
                 WHERE p.unit_id = ${unitId}::uuid AND p.corrected_at IS NULL
                   AND p.business_date BETWEEN ${query.from}::date AND ${query.to}::date
                   AND NOT (c.operator_id = ${me}::uuid AND c.status <> 'closed')
                 GROUP BY 1 ORDER BY 3 DESC`;
        // Devolvido no período: por quem executou, ou pela forma do pagamento devolvido (estorno no
        // cartão volta para a forma do cartão); sem a sessão não fechada de quem consulta (N14).
        const refunded =
          query.groupBy === 'operator'
            ? await tx.$queryRaw<RefundRow[]>`
                SELECT r.executed_by::text AS key, sum(r.amount)::text AS refunded
                  FROM sale_refunds r LEFT JOIN cash_sessions c ON c.id = r.session_id
                 WHERE r.unit_id = ${unitId}::uuid AND r.status = 'done'
                   AND r.executed_at >= ${range.gte} AND r.executed_at < ${range.lt}
                   AND NOT (coalesce(c.operator_id = ${me}::uuid AND c.status <> 'closed', false))
                 GROUP BY 1`
            : await tx.$queryRaw<RefundRow[]>`
                SELECT CASE WHEN r.method = 'card_reversal' THEN p.method ELSE r.method END AS key,
                       sum(r.amount)::text AS refunded
                  FROM sale_refunds r JOIN sale_payments p ON p.id = r.payment_id
                  LEFT JOIN cash_sessions c ON c.id = r.session_id
                 WHERE r.unit_id = ${unitId}::uuid AND r.status = 'done'
                   AND r.executed_at >= ${range.gte} AND r.executed_at < ${range.lt}
                   AND NOT (coalesce(c.operator_id = ${me}::uuid AND c.status <> 'closed', false))
                 GROUP BY 1`;
        refunds = new Map(refunded.map((r) => [r.key, money(r.refunded)]));
        for (const key of refunds.keys())
          if (!rows.some((r) => r.key === key)) rows.push({ key, count: 0, total: '0' });
        if (query.groupBy === 'operator') {
          labels = await userLabels(rows.map((r) => r.key));
        } else {
          labels = new Map(rows.map((r) => [r.key, PAYMENT_METHOD_LABELS[r.key as PaymentMethod]]));
        }
      }
      const out = rows.map((r) => ({
        key: r.key,
        label: labels.get(r.key) ?? '',
        count: r.count,
        total: money(r.total),
        refunded: refunds ? (refunds.get(r.key) ?? '0.00') : null,
      }));
      const total = out.reduce((a, r) => a + moneyToCents(r.total), 0n);
      return { groupBy: query.groupBy, rows: out, total: centsToMoney(total) };
    });
  }

  /**
   * Alertas da unidade, cada um para quem age sobre ele: caixa de outro dia (o operador vê o dele; quem
   * confere, todos), abertura em revisão e fechamento a conferir (`sales.approve`, de outra pessoa),
   * sangria a receber no cofre (`sales.approve` ou `finance.write`), pedidos pendentes (`sales.approve`,
   * que não é autor), devoluções a executar (`sales.write`) e vendas confirmadas sem pagamento há mais
   * de 24 h (`sales.read`). Sem nome de paciente nem valores do esperado.
   */
  async alerts(auth: RequestAuth, unitId: string): Promise<SalesAlertList> {
    this.assertUnit(auth, unitId);
    const me = auth.user.id;
    const can = (code: string) => hasAt(auth.grants, unitId, code);
    const approver = can('sales.approve');
    return this.db.run(async (tx) => {
      const today = await unitToday(tx, unitId);
      const out: SalesAlert[] = [];
      const sessions = await tx.cashSession.findMany({
        where: { unitId, status: { not: 'closed' }, ...(approver ? {} : { operatorId: me }) },
        orderBy: { openedAt: 'asc' },
      });
      const [users, registers] = await Promise.all([
        tx.user.findMany({
          where: { id: { in: sessions.map((s) => s.operatorId) } },
          select: { id: true, name: true },
        }),
        tx.financeAccount.findMany({
          where: { id: { in: sessions.map((s) => s.accountId) } },
          select: { id: true, name: true },
        }),
      ]);
      const who = new Map(users.map((u) => [u.id, u.name]));
      const register = new Map(registers.map((r) => [r.id, r.name]));
      for (const s of sessions) {
        const label = `${register.get(s.accountId) ?? 'Caixa'} de ${who.get(s.operatorId) ?? ''}`;
        if (s.businessDate.getTime() < today.getTime()) {
          out.push({
            kind: 'cash_session_day_over',
            unitId,
            refId: s.id,
            message: `${label} está aberto desde ${brDate(s.businessDate)}: faça a sangria e o fechamento`,
            createdAt: s.openedAt.toISOString(),
          });
        }
        if (!approver || s.operatorId === me) continue;
        if (s.status === 'opening_review') {
          out.push({
            kind: 'cash_opening_review',
            unitId,
            refId: s.id,
            message: `${label}: abertura com diferença, a recontar`,
            createdAt: s.openedAt.toISOString(),
          });
        } else if (s.status === 'submitted') {
          out.push({
            kind: 'cash_closing_to_confirm',
            unitId,
            refId: s.id,
            message: `${label}: fechamento a conferir`,
            createdAt: (s.submittedAt ?? s.openedAt).toISOString(),
          });
        }
      }
      if (approver || can('finance.write')) {
        // Sangria a receber no cofre e suprimento a entregar (decisão 21), de outra pessoa.
        const transfers = await tx.financeTransfer.findMany({
          where: {
            unitId,
            kind: { in: ['cash_withdrawal', 'cash_supply'] },
            status: 'pending_receipt',
            recordedBy: { not: me },
          },
          orderBy: { recordedAt: 'asc' },
        });
        for (const t of transfers) {
          const supply = t.kind === 'cash_supply';
          out.push({
            kind: supply ? 'cash_supply_to_confirm' : 'cash_withdrawal_to_receive',
            unitId,
            refId: t.id,
            message: supply
              ? `Suprimento de ${brMoney(t.amount.toFixed(2))} a entregar do cofre`
              : `Sangria de ${brMoney(t.amount.toFixed(2))} a receber no cofre`,
            createdAt: t.recordedAt.toISOString(),
          });
        }
      }
      if (approver) {
        const requests = await tx.saleRequest.findMany({
          where: {
            unitId,
            status: 'pending',
            requestedBy: { not: me },
            sale: { NOT: { authorIds: { has: me } } },
          },
          include: { sale: { select: { number: true } } },
          orderBy: { requestedAt: 'asc' },
        });
        const kinds = {
          discount: 'desconto',
          payment_correction: 'correção de pagamento',
          cancellation: 'cancelamento',
        };
        for (const r of requests) {
          out.push({
            kind: 'sale_request_pending',
            unitId,
            refId: r.id,
            message: `Pedido de ${kinds[r.kind as keyof typeof kinds]} ${r.sale.number ? `da venda ${String(r.sale.number)}` : 'de venda em rascunho'} aguardando aprovação`,
            createdAt: r.requestedAt.toISOString(),
          });
        }
      }
      if (can('sales.write')) {
        const refunds = await tx.saleRefund.findMany({
          where: { unitId, status: 'pending' },
          include: { sale: { select: { number: true } } },
          orderBy: { createdAt: 'asc' },
        });
        for (const r of refunds) {
          out.push({
            kind: 'refund_to_execute',
            unitId,
            refId: r.id,
            message: `Devolução de ${brMoney(r.amount.toFixed(2))} da venda ${String(r.sale.number ?? '')} a executar`,
            createdAt: r.createdAt.toISOString(),
          });
        }
      }
      const unpaid = await tx.sale.findMany({
        where: {
          unitId,
          status: 'confirmed',
          // A venda à empresa é paga pela fatura (4b): não entra no alerta do balcão.
          billing: 'counter',
          paidTotal: 0,
          total: { gt: 0 },
          confirmedAt: { lt: new Date(this.clock.now().getTime() - DAY_MS) },
        },
        select: { id: true, number: true, confirmedAt: true },
        orderBy: { confirmedAt: 'asc' },
        take: 100,
      });
      for (const s of unpaid) {
        out.push({
          kind: 'sale_unpaid_24h',
          unitId,
          refId: s.id,
          message: `Venda ${String(s.number ?? '')} confirmada há mais de 24 h sem pagamento`,
          createdAt: s.confirmedAt!.toISOString(),
        });
      }
      // M09 (P3): dose do pacote atrasada e pacote parado (`sales.read`, como a venda sem pagamento).
      out.push(...(await packageAlerts(tx, unitId, this.clock.now())));
      return { items: out };
    });
  }
}
