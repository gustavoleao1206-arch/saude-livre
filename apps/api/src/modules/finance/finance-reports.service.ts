import { Injectable } from '@nestjs/common';
import {
  type CashFlow,
  type CashFlowGroup,
  type CashFlowQueryParsed,
  centsToMoney,
  type FinanceAlert,
  type FinanceAlertList,
  type FinanceAlertQueryParsed,
  FINANCE_TITLE_FLAG_LABELS,
  type FinanceTitleFlag,
  moneyToCents,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { unitsWith } from '../purchases/purchase-rules.js';

type Num = { toFixed(d: number): string } | null;
const cents = (v: Num): bigint => (v === null ? 0n : moneyToCents(v.toFixed(2)));
const DAY_MS = 86_400_000;
/** Títulos por tipo de alerta (revisão da 4b, N6). */
const ALERTS_PER_KIND = 200;
const brMoney = (c: bigint) => `R$ ${centsToMoney(c).replace('.', ',')}`;

/** Início do período que contém o dia (semana de segunda-feira). */
export function bucketOf(day: string, group: CashFlowGroup): string {
  if (group === 'day') return day;
  if (group === 'month') return `${day.slice(0, 7)}-01`;
  const d = new Date(`${day}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * DAY_MS).toISOString().slice(0, 10);
}

/** Todos os períodos de `from` a `to` (para a série não ter buracos). */
export function bucketsBetween(from: string, to: string, group: CashFlowGroup): string[] {
  const out: string[] = [];
  let day = bucketOf(from, group);
  while (day <= to) {
    out.push(day);
    const d = new Date(`${day}T00:00:00Z`);
    if (group === 'day') d.setUTCDate(d.getUTCDate() + 1);
    else if (group === 'week') d.setUTCDate(d.getUTCDate() + 7);
    else d.setUTCMonth(d.getUTCMonth() + 1);
    day = d.toISOString().slice(0, 10);
  }
  return out;
}

/**
 * Fluxo de caixa e alertas do Financeiro (M06 2.4.14 e 4.4, Etapa 4b). `finance.read`: por unidade para
 * quem lê nela; os movimentos sem unidade (conta bancária da rede) e o consolidado, só para a rede. As vendas
 * a pessoas entram só somadas (S6, N16).
 */
@Injectable()
export class FinanceReportsService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
  ) {}

  /** Unidades do relatório e se entram os movimentos sem unidade (só a rede, sem unidade escolhida). */
  private scope(auth: RequestAuth, unitId: string | undefined): { units: string[]; withoutUnit: boolean } {
    const readable = unitsWith(auth.grants, auth.units, 'finance.read');
    if (unitId) {
      if (!readable.includes(unitId)) {
        throw new ProblemException('validation_failed', {
          errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você lê o financeiro' }],
        });
      }
      return { units: [unitId], withoutUnit: false };
    }
    return { units: readable, withoutUnit: networkPermissions(auth.grants).includes('finance.read') };
  }

  async cashFlow(auth: RequestAuth, q: CashFlowQueryParsed): Promise<CashFlow> {
    const { units, withoutUnit } = this.scope(auth, q.unitId);
    const from = new Date(`${q.from}T00:00:00Z`);
    const to = new Date(`${q.to}T00:00:00Z`);
    return this.db.run(async (tx) => {
      const realized = await tx.$queryRaw<{ d: Date; inflow: Num; outflow: Num }[]>`
        SELECT m.business_date AS d,
               sum(m.amount) FILTER (WHERE m.amount > 0) AS inflow,
               -sum(m.amount) FILTER (WHERE m.amount < 0) AS outflow
          FROM finance_movements m JOIN finance_accounts a ON a.id = m.account_id
         WHERE m.business_date BETWEEN ${from}::date AND ${to}::date
           -- revisão da 4b (N11): sem o saldo inicial (não é entrada de caixa) e sem as transferências entre contas;
           -- do trânsito, só a diferença de chegada (perda ou sobra real da sangria e do depósito)
           AND m.kind NOT IN ('transfer_in', 'transfer_out', 'opening')
           -- 0.16.0: o estorno de uma sangria (volta do trânsito ao caixa) também é movimento entre contas
           AND NOT (m.kind = 'reversal' AND m.transfer_id IS NOT NULL)
           -- 0.23.0 (C-23): o estorno da diferença de chegada (depósito estornado) desfaz a perda ou a sobra
           AND (a.kind <> 'transit' OR m.kind = 'cash_difference'
                OR (m.kind = 'reversal' AND EXISTS (SELECT 1 FROM finance_movements o
                                                     WHERE o.id = m.reverses_id AND o.kind = 'cash_difference')))
           AND (m.unit_id = ANY(${units}::uuid[]) OR (${withoutUnit} AND m.unit_id IS NULL))
         GROUP BY m.business_date`;
      const forecast = await tx.$queryRaw<{ d: Date; inflow: Num; outflow: Num }[]>`
        SELECT t.due_on AS d,
               sum((coalesce(t.net_amount, t.amount) - t.settled_amount)) FILTER (WHERE t.direction = 'receivable') AS inflow,
               sum((coalesce(t.net_amount, t.amount) - t.settled_amount)) FILTER (WHERE t.direction = 'payable') AS outflow
          FROM finance_titles t
         WHERE t.status IN ('to_review', 'open', 'approved', 'partially_settled')
           AND t.due_on BETWEEN ${from}::date AND ${to}::date AND t.unit_id = ANY(${units}::uuid[])
         GROUP BY t.due_on`;
      const [overdue] = await tx.$queryRaw<{ inflow: Num; outflow: Num }[]>`
        SELECT sum((coalesce(t.net_amount, t.amount) - t.settled_amount)) FILTER (WHERE t.direction = 'receivable') AS inflow,
               sum((coalesce(t.net_amount, t.amount) - t.settled_amount)) FILTER (WHERE t.direction = 'payable') AS outflow
          FROM finance_titles t
         WHERE t.status IN ('to_review', 'open', 'approved', 'partially_settled')
           AND t.due_on < ${from}::date AND t.unit_id = ANY(${units}::uuid[])`;
      // Revisão da 4b (N12): o título sem vencimento fica à parte (a nota sem duplicatas, até a conferência).
      const [noDue] = await tx.$queryRaw<{ inflow: Num; outflow: Num }[]>`
        SELECT sum((coalesce(t.net_amount, t.amount) - t.settled_amount - t.written_off_amount))
                 FILTER (WHERE t.direction = 'receivable') AS inflow,
               sum((coalesce(t.net_amount, t.amount) - t.settled_amount - t.written_off_amount))
                 FILTER (WHERE t.direction = 'payable') AS outflow
          FROM finance_titles t
         WHERE t.status IN ('to_review', 'open', 'approved', 'partially_settled')
           AND t.due_on IS NULL AND t.unit_id = ANY(${units}::uuid[])`;
      const [transit] = await tx.$queryRaw<{ total: Num }[]>`
        SELECT sum(amount) AS total FROM finance_transfers
         WHERE status IN ('in_transit', 'pending_receipt') AND kind IN ('deposit', 'cash_withdrawal')
           AND unit_id = ANY(${units}::uuid[])`;
      const [people] = await tx.$queryRaw<{ total: Num }[]>`
        SELECT sum(greatest(s.total - (s.paid_total - s.refunded_total - s.refund_pending_total), 0)) AS total
          FROM sales s
         WHERE s.customer_kind = 'person' AND s.status = 'confirmed' AND s.unit_id = ANY(${units}::uuid[])`;

      const rows = new Map(
        bucketsBetween(q.from, q.to, q.groupBy).map((p) => [
          p,
          { realizedIn: 0n, realizedOut: 0n, forecastIn: 0n, forecastOut: 0n },
        ]),
      );
      const add = (d: Date, key: 'realizedIn' | 'realizedOut' | 'forecastIn' | 'forecastOut', value: Num) => {
        const row = rows.get(bucketOf(d.toISOString().slice(0, 10), q.groupBy));
        if (row) row[key] += cents(value);
      };
      for (const r of realized) {
        add(r.d, 'realizedIn', r.inflow);
        add(r.d, 'realizedOut', r.outflow);
      }
      for (const r of forecast) {
        add(r.d, 'forecastIn', r.inflow);
        add(r.d, 'forecastOut', r.outflow);
      }
      const money = (r: { realizedIn: bigint; realizedOut: bigint; forecastIn: bigint; forecastOut: bigint }) => ({
        realizedIn: centsToMoney(r.realizedIn),
        realizedOut: centsToMoney(r.realizedOut),
        forecastIn: centsToMoney(r.forecastIn),
        forecastOut: centsToMoney(r.forecastOut),
        net: centsToMoney(r.realizedIn + r.forecastIn - r.realizedOut - r.forecastOut),
      });
      const totals = [...rows.values()].reduce(
        (a, r) => ({
          realizedIn: a.realizedIn + r.realizedIn,
          realizedOut: a.realizedOut + r.realizedOut,
          forecastIn: a.forecastIn + r.forecastIn,
          forecastOut: a.forecastOut + r.forecastOut,
        }),
        { realizedIn: 0n, realizedOut: 0n, forecastIn: 0n, forecastOut: 0n },
      );
      return {
        from: q.from,
        to: q.to,
        unitId: q.unitId ?? null,
        groupBy: q.groupBy,
        rows: [...rows.entries()].map(([period, r]) => ({ period, ...money(r) })),
        totals: money(totals),
        overdueIn: centsToMoney(cents(overdue?.inflow ?? null)),
        overdueOut: centsToMoney(cents(overdue?.outflow ?? null)),
        noDueIn: centsToMoney(cents(noDue?.inflow ?? null)),
        noDueOut: centsToMoney(cents(noDue?.outflow ?? null)),
        inTransit: centsToMoney(cents(transit?.total ?? null)),
        personSalesOpen: centsToMoney(cents(people?.total ?? null)),
        asOf: this.clock.now().toISOString(),
      };
    });
  }

  /** Alertas do Financeiro (4b), das unidades com `finance.read`; a divergência do razão, só para a rede. */
  /**
   * (0.30.1, ADR-0025, M14c) Os títulos em aberto que vencem de amanhã até `days` dias, pelo dia de cada unidade, para a
   * rotina `title_due_soon` da central de avisos. A data do aviso é o vencimento. A lista de alertas do Financeiro
   * (`alerts`) não muda: o vencido continua lá (`title_overdue`).
   */
  async dueSoon(
    auth: RequestAuth,
    unitId: string,
    days: number,
  ): Promise<{ unitId: string; refId: string; message: string; dueOn: string }[]> {
    const { units } = this.scope(auth, unitId);
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const rows = await tx.$queryRaw<
        { id: string; unit_id: string; direction: string; description: string; due_on: Date }[]
      >`
        SELECT t.id::text, t.unit_id::text, t.direction, t.description, t.due_on
          FROM finance_titles t JOIN units u ON u.tenant_id = t.tenant_id AND u.id = t.unit_id
         WHERE t.unit_id = ANY(${units}::uuid[])
           AND t.status IN ('to_review', 'open', 'approved', 'partially_settled')
           AND t.due_on > (${now}::timestamptz AT TIME ZONE u.timezone)::date
           AND t.due_on <= (${now}::timestamptz AT TIME ZONE u.timezone)::date + ${days}::int
         ORDER BY t.due_on, t.id
         LIMIT ${ALERTS_PER_KIND}`;
      return rows.map((t) => {
        const due = t.due_on.toISOString().slice(0, 10);
        return {
          unitId: t.unit_id,
          refId: t.id,
          dueOn: due,
          message: `${t.direction === 'payable' ? 'A pagar' : 'A receber'}: ${t.description} vence em ${due.split('-').reverse().join('/')}`,
        };
      });
    });
  }

  async alerts(auth: RequestAuth, q: FinanceAlertQueryParsed): Promise<FinanceAlertList> {
    const { units, withoutUnit: network } = this.scope(auth, q.unitId);
    const now = this.clock.now();
    const daysAgo = (n: number) => new Date(now.getTime() - n * DAY_MS);
    return this.db.run(async (tx) => {
      const out: FinanceAlert[] = [];
      // Revisão da 4b (N6): uma busca por tipo de alerta, cada uma com o seu limite (antes, os 500 títulos
      // abertos mais antigos escondiam os alertas novos); N5: o título já pago com marca também avisa.
      const select = {
        id: true,
        unitId: true,
        direction: true,
        origin: true,
        status: true,
        description: true,
        dueOn: true,
        amount: true,
        netAmount: true,
        settledAmount: true,
        flags: true,
        createdAt: true,
        approvedAt: true,
      } as const;
      const open = ['to_review', 'open', 'approved', 'partially_settled'];
      const find = (where: Prisma.FinanceTitleWhereInput) =>
        tx.financeTitle.findMany({
          where: { unitId: { in: units }, ...where },
          select,
          orderBy: { createdAt: 'asc' },
          take: ALERTS_PER_KIND,
        });
      const groups = await Promise.all([
        find({ status: 'to_review' }),
        find({
          direction: 'payable',
          status: 'open',
          origin: { in: ['manual', 'stock_receipt', 'legacy'] },
          NOT: { flags: { has: 'approval_waived' } },
        }),
        find({ status: { in: open }, dueOn: { lt: new Date(now.getTime() + DAY_MS) } }),
        find({ status: { in: open }, NOT: { flags: { isEmpty: true } } }),
        find({
          status: { in: ['partially_settled', 'settled'] },
          flags: { hasSome: ['receipt_reversed_paid', 'supplier_return'] },
        }),
        find({ status: { in: open }, origin: 'refund', direction: 'payable' }),
        find({
          status: { in: open },
          origin: { in: ['counter_pix', 'counter_transfer'] },
          createdAt: { lt: daysAgo(3) },
        }),
        find({ status: { in: open }, origin: 'acquirer_debit', createdAt: { lt: daysAgo(30) } }),
      ]);
      const titles = [...new Map(groups.flat().map((t) => [t.id, t])).values()];
      // Vencido pelo dia de cada unidade (como `overdue` no título), não pelo dia UTC.
      const unitDays = await tx.$queryRaw<{ id: string; d: Date }[]>`
        SELECT id::text, (now() AT TIME ZONE timezone)::date AS d FROM units`;
      const todayOf = new Map(unitDays.map((u) => [u.id, u.d.getTime()]));
      const fallback = new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`).getTime();
      for (const t of titles) {
        const base = { unitId: t.unitId, refId: t.id, createdAt: t.createdAt.toISOString() };
        const openCents = cents(t.netAmount ?? t.amount) - cents(t.settledAmount);
        const isOpen = open.includes(t.status);
        for (const flag of t.flags as FinanceTitleFlag[]) {
          if (flag === 'approval_waived') continue;
          if (!isOpen && flag !== 'receipt_reversed_paid' && flag !== 'supplier_return') continue;
          out.push({ ...base, kind: 'title_flagged', message: `${t.description}: ${FINANCE_TITLE_FLAG_LABELS[flag]}` });
        }
        if (!isOpen) continue;
        if (t.status === 'to_review') {
          out.push({ ...base, kind: 'title_to_review', message: `${t.description}: conferir valores e vencimentos` });
        }
        if (
          t.direction === 'payable' &&
          t.status === 'open' &&
          ['manual', 'stock_receipt', 'legacy'].includes(t.origin) &&
          !t.flags.includes('approval_waived')
        ) {
          out.push({ ...base, kind: 'payable_to_approve', message: `${t.description}: esperando a aprovação` });
        }
        if (t.dueOn && t.dueOn.getTime() < (todayOf.get(t.unitId) ?? fallback) && openCents > 0n) {
          out.push({
            ...base,
            kind: 'title_overdue',
            message: `${t.description}: vencido, falta ${brMoney(openCents)}`,
          });
        }
        if (t.origin === 'refund' && t.direction === 'payable') {
          out.push({ ...base, kind: 'refund_to_pay', message: `${t.description}: pagar ${brMoney(openCents)}` });
        }
        if (['counter_pix', 'counter_transfer'].includes(t.origin) && t.createdAt < daysAgo(3)) {
          out.push({
            ...base,
            kind: 'counter_pix_unconfirmed',
            message: `${t.description}: sem baixa há mais de 3 dias (confira o extrato)`,
          });
        }
        if (t.origin === 'acquirer_debit' && t.createdAt < daysAgo(30)) {
          out.push({
            ...base,
            kind: 'acquirer_debit_open',
            message: `${t.description}: débito do adquirente em aberto há mais de 30 dias`,
          });
        }
      }
      // 0.16.1 (decisão 37): a despesa lançada já paga espera a conferência posterior; a fixa, a aprovação do modelo.
      const paidUpfront = await tx.financeTitle.findMany({
        where: {
          unitId: { in: units },
          flags: { has: 'paid_upfront' },
          postReviewedAt: null,
          status: { not: 'cancelled' },
        },
        select: { id: true, unitId: true, description: true, createdAt: true },
        take: 100,
      });
      for (const t of paidUpfront) {
        out.push({
          kind: 'paid_upfront_to_review',
          unitId: t.unitId,
          refId: t.id,
          createdAt: t.createdAt.toISOString(),
          message: `${t.description}: despesa já paga, esperando a conferência`,
        });
      }
      const recurring = await tx.financeRecurringPayable.findMany({
        where: { unitId: { in: units }, status: 'pending_approval' },
        select: { id: true, unitId: true, description: true, createdAt: true },
        take: 100,
      });
      for (const r of recurring) {
        out.push({
          kind: 'recurring_to_approve',
          unitId: r.unitId,
          refId: r.id,
          createdAt: r.createdAt.toISOString(),
          message: `${r.description}: despesa fixa esperando a aprovação`,
        });
      }
      const transfers = await tx.financeTransfer.findMany({
        where: {
          unitId: { in: units },
          kind: { in: ['deposit', 'cash_withdrawal'] },
          status: { in: ['in_transit', 'pending_receipt'] },
          recordedAt: { lt: daysAgo(2) },
        },
        select: { id: true, unitId: true, amount: true, kind: true, recordedAt: true },
        take: 100,
      });
      for (const t of transfers) {
        out.push({
          kind: 'deposit_in_transit',
          unitId: t.unitId,
          refId: t.id,
          message: `${t.kind === 'deposit' ? 'Depósito' : 'Sangria'} de ${brMoney(cents(t.amount))} em trânsito há mais de 2 dias`,
          createdAt: t.recordedAt.toISOString(),
        });
      }
      if (network && !q.unitId) {
        const [divergences] = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM finance_ledger_divergences()`;
        if ((divergences?.n ?? 0) > 0) {
          out.push({
            kind: 'ledger_divergence',
            unitId: null,
            refId: null,
            message: `A conferência do razão encontrou ${String(divergences!.n)} diferença(s)`,
            createdAt: now.toISOString(),
          });
        }
      }
      return { items: out };
    });
  }
}
