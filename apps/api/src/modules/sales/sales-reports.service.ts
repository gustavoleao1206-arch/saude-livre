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
    if ((query.groupBy === 'operator' || query.groupBy === 'method') && !approver) {
      throw new ProblemException('access.forbidden');
    }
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
      if (query.groupBy === 'day' || query.groupBy === 'item') {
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
        if (query.groupBy === 'operator') {
          const users = await tx.user.findMany({
            where: { id: { in: rows.map((r) => r.key) } },
            select: { id: true, name: true },
          });
          labels = new Map(users.map((u) => [u.id, u.name]));
        } else {
          labels = new Map(rows.map((r) => [r.key, PAYMENT_METHOD_LABELS[r.key as PaymentMethod]]));
        }
      }
      const out = rows.map((r) => ({
        key: r.key,
        label: labels.get(r.key) ?? '',
        count: r.count,
        total: money(r.total),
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
        const transfers = await tx.financeTransfer.findMany({
          where: { unitId, kind: 'cash_withdrawal', status: 'pending_receipt', recordedBy: { not: me } },
          orderBy: { recordedAt: 'asc' },
        });
        for (const t of transfers) {
          out.push({
            kind: 'cash_withdrawal_to_receive',
            unitId,
            refId: t.id,
            message: `Sangria de ${brMoney(t.amount.toFixed(2))} a receber no cofre`,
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
      return { items: out };
    });
  }
}
