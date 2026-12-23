import { Injectable } from '@nestjs/common';
import {
  type CashFlow,
  type CashFlowGroup,
  type CashFlowProjection,
  type CashFlowQueryParsed,
  centsToMoney,
  type FinanceAlert,
  type FinanceAlertList,
  type FinanceAlertQueryParsed,
  type FinanceCashMovementPage,
  type FinanceCashMovementQueryParsed,
  FINANCE_TITLE_FLAG_LABELS,
  type FinanceTitleFlag,
  moneyToCents,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { CursorCodec, invalidCursor, pageFrom } from '../../core/pagination/cursor.js';
import { type Sql, sql } from '../../core/tenancy/sql.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { unitToday } from '../cash/cash.service.js';
import { unitsWith } from '../purchases/purchase-rules.js';
import { FinanceSettlementsService, TITLES_NEEDING_APPROVAL } from './finance-settlements.service.js';
import { settledTitles } from './finance-counterparty.js';

type Num = { toFixed(d: number): string } | null;
const cents = (v: Num): bigint => (v === null ? 0n : moneyToCents(v.toFixed(2)));
const iso = (d: Date): string => d.toISOString().slice(0, 10);
const DAY_MS = 86_400_000;
/** Títulos por tipo de alerta (revisão da 4b, N6). */
const ALERTS_PER_KIND = 200;
const brMoney = (c: bigint) => `R$ ${centsToMoney(c).replace('.', ',')}`;

/** O movimento `m` da conta `a` é dinheiro que entrou ou saiu de verdade: a regra do realizado, no fluxo e nos lançamentos dele. */
const REALIZED: Sql = sql`(
           -- revisão da 4b (N11): sem o saldo inicial (não é entrada de caixa) e sem as transferências entre contas;
           -- do trânsito, só a diferença de chegada (perda ou sobra real da sangria e do depósito)
           m.kind NOT IN ('transfer_in', 'transfer_out', 'opening')
           -- 0.16.0: o estorno de uma sangria (volta do trânsito ao caixa) também é movimento entre contas
           AND NOT (m.kind = 'reversal' AND m.transfer_id IS NOT NULL)
           -- 0.23.0 (C-23): o estorno da diferença de chegada (depósito estornado) desfaz a perda ou a sobra
           AND (a.kind <> 'transit' OR m.kind = 'cash_difference'
                OR (m.kind = 'reversal' AND EXISTS (SELECT 1 FROM finance_movements o
                                                     WHERE o.id = m.reverses_id AND o.kind = 'cash_difference'))))`;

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
    private readonly cursors: CursorCodec,
    private readonly settlements: FinanceSettlementsService,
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
           AND ${REALIZED}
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
        projection: await this.projection(tx, auth, q, units, withoutUnit, realized),
        asOf: this.clock.now().toISOString(),
      };
    });
  }

  /**
   * (0.86.0, ADR-0064) O saldo dia a dia: o realizado até hoje e, daí em diante, o previsto pelo que falta baixar. O a pagar vencido
   * entra hoje, porque pode sair a qualquer momento; o a receber vencido fica fora e aparece à parte.
   */
  private async projection(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    q: CashFlowQueryParsed,
    units: readonly string[],
    withoutUnit: boolean,
    realized: readonly { d: Date; inflow: Num; outflow: Num }[],
  ): Promise<CashFlowProjection> {
    const first = q.unitId ?? units[0];
    const cutoff = first ? iso(await unitToday(tx, first)) : this.clock.now().toISOString().slice(0, 10);
    const start = q.from < cutoff ? q.from : cutoff;
    const forecast = await tx.$queryRaw<{ d: Date | null; inflow: Num; outflow: Num }[]>`
      SELECT CASE WHEN t.due_on < ${cutoff}::date THEN NULL ELSE t.due_on END AS d,
             sum(coalesce(t.net_amount, t.amount) - t.settled_amount - t.written_off_amount)
               FILTER (WHERE t.direction = 'receivable') AS inflow,
             sum(coalesce(t.net_amount, t.amount) - t.settled_amount - t.written_off_amount)
               FILTER (WHERE t.direction = 'payable') AS outflow
        FROM finance_titles t
       WHERE t.status IN ('to_review', 'open', 'approved', 'partially_settled')
         AND t.due_on <= greatest(${q.to}::date, ${cutoff}::date) AND t.unit_id = ANY(${units}::uuid[])
       GROUP BY 1`;
    const overdue = forecast.find((r) => r.d === null);
    const overdueOut = cents(overdue?.outflow ?? null);

    // As contas do saldo: na rede, todas; na unidade, as dela e as do CNPJ sem unidade, mais o que está a caminho.
    const scoped = !withoutUnit;
    const accounts = await tx.$queryRaw<{ id: string; network: boolean; legal_entity_id: string }[]>`
      SELECT a.id, a.unit_id IS NULL AS network, a.legal_entity_id FROM finance_accounts a
       WHERE NOT ${scoped} OR a.unit_id = ANY(${units}::uuid[])
          OR (a.kind = 'bank' AND a.unit_id IS NULL
              AND a.legal_entity_id IN (SELECT u.legal_entity_id FROM units u WHERE u.id = ANY(${units}::uuid[])))`;
    const networkReader = networkPermissions(auth.grants).includes('finance.read');
    const [counting] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM cash_sessions c
       WHERE c.operator_id = ${auth.user.id}::uuid AND c.status <> 'closed'`;
    const shared = accounts.filter((a) => scoped && a.network);
    const hidden =
      (counting?.n ?? 0) > 0 ? 'cash_session' : shared.length > 0 && !networkReader ? 'network_account' : null;
    const sharedWith = shared.length
      ? await tx.unit.findMany({
          where: {
            legalEntityId: { in: [...new Set(shared.map((a) => a.legal_entity_id))] },
            id: { notIn: [...units] },
            status: 'active',
          },
          select: { name: true },
          orderBy: { name: 'asc' },
        })
      : [];
    const moved = hidden
      ? []
      : await tx.$queryRaw<{ d: Date | null; net: Num }[]>`
          SELECT CASE WHEN m.business_date < ${start}::date THEN NULL ELSE m.business_date END AS d, sum(m.amount) AS net
            FROM finance_movements m JOIN finance_accounts a ON a.id = m.account_id
           WHERE m.account_id = ANY(${accounts.map((a) => a.id)}::uuid[])
              OR (${scoped} AND a.kind = 'transit' AND m.unit_id = ANY(${units}::uuid[])
                  -- O encontro de contas não é dinheiro a caminho: entre duas unidades do CNPJ, cada uma ficaria com um lado.
                  AND NOT EXISTS (SELECT 1 FROM finance_settlement_batches b
                                   WHERE b.id = m.settlement_batch_id AND b.link_kind = 'credit_offset'))
           GROUP BY 1`;

    const byDay = <T extends { d: Date | null }>(rows: readonly T[]) =>
      new Map(rows.flatMap((r) => (r.d ? [[iso(r.d), r] as const] : [])));
    const movedOn = byDay(moved);
    const realizedOn = byDay(realized);
    const forecastOn = byDay(forecast);
    const rows = new Map(
      bucketsBetween(q.from, q.to, q.groupBy).map((p) => [
        p,
        { realizedIn: 0n, realizedOut: 0n, forecastIn: 0n, forecastOut: 0n, other: 0n, balance: 0n },
      ]),
    );
    let balance = cents(moved.find((r) => r.d === null)?.net ?? null);
    let opening = balance;
    let firstNegative: CashFlowProjection['firstNegative'] = null;
    // Antes do período, só os dias com lançamento ou vencimento: um período distante não percorre os anos até lá.
    const before = [...new Set([cutoff, ...movedOn.keys(), ...forecastOn.keys()])]
      .filter((day) => day >= start && day < q.from)
      .sort();
    for (const day of [...before, ...bucketsBetween(q.from, q.to, 'day')]) {
      if (day === q.from) opening = balance;
      const net = cents(movedOn.get(day)?.net ?? null);
      const ins = cents(realizedOn.get(day)?.inflow ?? null);
      const outs = cents(realizedOn.get(day)?.outflow ?? null);
      const planned = day >= cutoff ? forecastOn.get(day) : undefined;
      const inflow = cents(planned?.inflow ?? null);
      const outflow = cents(planned?.outflow ?? null) + (day === cutoff ? overdueOut : 0n);
      balance += net + inflow - outflow;
      if (day >= cutoff && balance < 0n && !firstNegative && !hidden) {
        firstNegative = { on: day, balance: centsToMoney(balance) };
      }
      const row = day >= q.from ? rows.get(bucketOf(day, q.groupBy)) : undefined;
      if (!row) continue;
      row.realizedIn += ins;
      row.realizedOut += outs;
      row.forecastIn += inflow;
      row.forecastOut += outflow;
      row.other += net - ins + outs;
      row.balance = balance;
    }
    const seen = (value: bigint) => (hidden ? null : centsToMoney(value));
    return {
      cutoff,
      rows: [...rows.entries()].map(([period, r]) => ({
        period,
        realizedIn: centsToMoney(r.realizedIn),
        realizedOut: centsToMoney(r.realizedOut),
        forecastIn: centsToMoney(r.forecastIn),
        forecastOut: centsToMoney(r.forecastOut),
        other: seen(r.other),
        balance: seen(r.balance),
      })),
      opening: seen(opening),
      closing: seen(balance),
      current: seen(moved.reduce((a, r) => a + cents(r.net), 0n)),
      firstNegative,
      overdueOut: centsToMoney(overdueOut),
      overdueIn: centsToMoney(cents(overdue?.inflow ?? null)),
      hidden,
      sharedWith: sharedWith.map((u) => u.name),
    };
  }

  /** (0.86.0, ADR-0064) Os lançamentos que explicam o fluxo, com a mesma regra do realizado, do mais novo. */
  async movements(auth: RequestAuth, q: FinanceCashMovementQueryParsed): Promise<FinanceCashMovementPage> {
    const { units, withoutUnit } = this.scope(auth, q.unitId);
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = q.cursor ? this.cursors.decodeName('finance_cash_movements', owner, q.cursor) : null;
    if (after && !/^\d{4}-\d{2}-\d{2}$/.test(after.name)) throw invalidCursor();
    const side =
      q.side === 'other'
        ? sql`NOT ${REALIZED}`
        : q.side === 'in'
          ? sql`(${REALIZED} AND m.amount > 0)`
          : q.side === 'out'
            ? sql`(${REALIZED} AND m.amount < 0)`
            : REALIZED;
    return this.db.run(async (tx) => {
      // Decisão 20: o caixa em uso não mostra os lançamentos (o esperado é cego), nem a quem não o opera.
      const inUse = await tx.cashSession.findMany({
        where: {
          unitId: { in: units },
          OR: [{ status: { in: ['open', 'recount'] } }, { operatorId: auth.user.id, status: { not: 'closed' } }],
        },
        select: { accountId: true },
      });
      const registers = [...new Set(inUse.map((c) => c.accountId))];
      const found = await tx.$queryRaw<{ id: string; d: Date }[]>`
        SELECT m.id, m.business_date AS d
          FROM finance_movements m JOIN finance_accounts a ON a.id = m.account_id
         WHERE m.business_date BETWEEN ${q.from}::date AND ${q.to}::date AND ${side}
           AND (m.unit_id = ANY(${units}::uuid[]) OR (${withoutUnit} AND m.unit_id IS NULL))
           AND NOT (m.account_id = ANY(${registers}::uuid[]))
           AND (${after?.name ?? null}::date IS NULL
                OR (m.business_date, m.id) < (${after?.name ?? null}::date, ${after?.id ?? null}::uuid))
         ORDER BY m.business_date DESC, m.id DESC
         LIMIT ${q.limit + 1}`;
      const page = pageFrom(found, q.limit, (last) =>
        this.cursors.encodeName('finance_cash_movements', owner, { name: iso(last.d), id: last.id }),
      );
      const rows = await tx.financeMovement.findMany({ where: { id: { in: page.items.map((r) => r.id) } } });
      const row = new Map(rows.map((r) => [r.id, r]));
      const ordered = page.items.map((r) => row.get(r.id)!);
      const [views, accounts, titles] = await Promise.all([
        this.settlements.movementViews(tx, ordered),
        tx.financeAccount.findMany({
          where: { id: { in: [...new Set(ordered.map((r) => r.accountId))] } },
          select: { id: true, name: true },
        }),
        settledTitles(
          tx,
          auth,
          ordered.map((r) => r.settlementBatchId),
        ),
      ]);
      const account = new Map(accounts.map((a) => [a.id, a]));
      return {
        items: views.map((v, i) => {
          const settled = v.settlementBatchId ? (titles.get(v.settlementBatchId) ?? []) : [];
          return {
            ...v,
            account: account.get(ordered[i]!.accountId)!,
            titles: settled.slice(0, 3),
            titlesCount: settled.length,
          };
        }),
        nextCursor: page.nextCursor,
        hiddenRegisters: registers.length,
      };
    });
  }

  /**
   * (0.92.0, ADR-0025) Os títulos em aberto que vencem de hoje até `days` dias, pelo dia de cada unidade, para a rotina
   * `title_due_soon` da central de avisos. O vencido continua nos alertas do Financeiro (`title_overdue`), que não mudam.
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
        {
          id: string;
          unit_id: string;
          direction: string;
          description: string;
          due_on: Date;
          open: Num;
          today: boolean;
        }[]
      >`
        SELECT t.id::text, t.unit_id::text, t.direction, t.description, t.due_on,
               coalesce(t.net_amount, t.amount) - t.settled_amount - t.written_off_amount AS open,
               t.due_on = (${now}::timestamptz AT TIME ZONE u.timezone)::date AS today
          FROM finance_titles t JOIN units u ON u.tenant_id = t.tenant_id AND u.id = t.unit_id
         WHERE t.unit_id = ANY(${units}::uuid[])
           AND t.status IN ('to_review', 'open', 'approved', 'partially_settled')
           AND coalesce(t.net_amount, t.amount) - t.settled_amount - t.written_off_amount > 0
           AND t.due_on >= (${now}::timestamptz AT TIME ZONE u.timezone)::date
           AND t.due_on <= (${now}::timestamptz AT TIME ZONE u.timezone)::date + ${days}::int
         ORDER BY t.due_on, t.id
         LIMIT ${ALERTS_PER_KIND}`;
      return rows.map((t) => {
        const dueOn = iso(t.due_on);
        const when = t.today ? 'vence hoje' : `vence em ${dueOn.split('-').reverse().join('/')}`;
        return {
          unitId: t.unit_id,
          refId: t.id,
          dueOn,
          message: `${t.direction === 'payable' ? 'A pagar' : 'A receber'}: ${t.description}, ${when}, falta ${brMoney(cents(t.open))}`,
        };
      });
    });
  }

  /** Alertas do Financeiro (4b), das unidades com `finance.read`; a divergência do razão, só para a rede. */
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
          origin: { in: [...TITLES_NEEDING_APPROVAL] },
          NOT: { flags: { has: 'approval_waived' } },
        }),
        find({ status: { in: open }, dueOn: { lt: new Date(now.getTime() + DAY_MS) } }),
        find({ status: { in: open }, NOT: { flags: { isEmpty: true } } }),
        find({
          status: { in: ['partially_settled', 'settled'] },
          flags: { hasSome: ['receipt_reversed_paid', 'supplier_return', 'note_cancelled'] },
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
          if (!isOpen && !['receipt_reversed_paid', 'supplier_return', 'note_cancelled'].includes(flag)) continue;
          out.push({ ...base, kind: 'title_flagged', message: `${t.description}: ${FINANCE_TITLE_FLAG_LABELS[flag]}` });
        }
        if (!isOpen) continue;
        if (t.status === 'to_review') {
          out.push({ ...base, kind: 'title_to_review', message: `${t.description}: conferir valores e vencimentos` });
        }
        if (
          t.direction === 'payable' &&
          t.status === 'open' &&
          TITLES_NEEDING_APPROVAL.has(t.origin) &&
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
