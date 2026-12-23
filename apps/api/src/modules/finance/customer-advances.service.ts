import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  type CustomerAdvanceCustomer,
  type CustomerAdvanceCustomerPage,
  type CustomerAdvanceCustomerRef,
  type CustomerAdvanceCustomerSearchParsed,
  type CustomerAdvanceEvent,
  type CustomerAdvanceQuery,
  type CustomerAdvanceSale,
  type CustomerAdvanceSalePage,
  type CustomerAdvanceSaleQueryParsed,
  type CustomerAdvanceStatement,
  type CustomerAdvanceSummary,
  type CustomerCreditOffset,
  type CustomerCreditOffsetRequestSchema,
  FINANCE_TITLE_OPEN_STATUSES,
  moneyToCents,
  SettlementBatchCreateRequestSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, invalidCursor, pageFrom } from '../../core/pagination/cursor.js';
import { type Sql, sql } from '../../core/tenancy/sql.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { unitToday } from '../cash/cash.service.js';
import { displayNameOf, todayIn } from '../patients/patient-rules.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { advancePeriod } from './customer-advances.js';
import { FinanceSettlementsService } from './finance-settlements.service.js';
import { FinanceTitlesService } from './finance-titles.service.js';
import { plainSql, plainText } from './plain-text.js';

type Num = { toFixed(d: number): string } | null;
const money = (v: Num): string => (v === null ? '0.00' : v.toFixed(2));
const iso = (d: Date): string => d.toISOString().slice(0, 10);
const cents = (v: Num): bigint => (v === null ? 0n : moneyToCents(v.toFixed(2)));
const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

type CustomerKind = CustomerAdvanceCustomerRef['kind'];
export type CustomerCreditOffsetInput = z.output<typeof CustomerCreditOffsetRequestSchema>;

interface MovementRow {
  readonly opening: Num;
  readonly received: Num;
  readonly returned: Num;
  readonly recognized: Num;
  readonly receivable_change: Num;
  readonly closing: Num;
  readonly receivable: Num;
}
const movementOf = (r: MovementRow) => ({
  opening: money(r.opening),
  received: money(r.received),
  returned: money(r.returned),
  recognized: money(r.recognized),
  receivableChange: money(r.receivable_change),
  closing: money(r.closing),
  receivable: money(r.receivable),
});

/** O saldo de cada venda até o dia: recebido − devolvido − receita já lançada (positivo, adiantamento; negativo, a receber). */
export const saleBalances = (units: readonly string[], until: string): Sql => sql`
  SELECT v.unit_id, v.sale_id, sum(v.received) AS received, sum(v.returned) AS returned,
         sum(v.recognized) AS recognized, sum(v.received - v.returned - v.recognized) AS net
    FROM sale_customer_events v
   WHERE v.unit_id = ANY(${units}::uuid[]) AND v.occurred_on <= ${until}::date
   GROUP BY v.unit_id, v.sale_id`;

/** As doses de cada venda ainda sem aplicação, hoje, com o primeiro vencimento. */
const OPEN_DOSES = sql`
  SELECT e.sale_id, count(*)::int AS doses, min(e.usable_until) AS usable_until
    FROM dose_entitlements e
   WHERE e.status NOT IN ('applied', 'cancelled')
   GROUP BY e.sale_id`;

/**
 * Adiantamento de clientes (ADR-0055 §2.7): o que foi pago e ainda não virou dose aplicada. Tudo sai dos fatos com data da
 * visão `sale_customer_events`, então o saldo de qualquer dia é a soma até ele. `finance.read` na unidade da venda.
 */
@Injectable()
export class CustomerAdvancesService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly cursors: CursorCodec,
    private readonly audit: AuditService,
    private readonly titles: FinanceTitlesService,
    private readonly settlements: FinanceSettlementsService,
  ) {}

  private units(auth: RequestAuth, unitId: string | undefined): AccessibleUnit[] {
    const units = auth.units.filter(
      (u) => hasAt(auth.grants, u.id, 'finance.read') && (unitId === undefined || u.id === unitId),
    );
    if (unitId !== undefined && units.length === 0) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você lê o financeiro' }],
      });
    }
    return units;
  }

  async summary(auth: RequestAuth, query: CustomerAdvanceQuery): Promise<CustomerAdvanceSummary> {
    const units = this.units(auth, query.unitId);
    const ids = units.map((u) => u.id);
    const { from, until } = advancePeriod(query.month, units, this.clock.now());
    return this.db.run(async (tx) => {
      // Uma linha por unidade e a do total (unit_id nulo).
      const rows = await tx.$queryRaw<(MovementRow & { unit_id: string | null })[]>`
        WITH s AS (
          SELECT v.unit_id, v.sale_id,
                 coalesce(sum(v.received - v.returned - v.recognized) FILTER (WHERE v.occurred_on < ${from}::date), 0)
                   AS before,
                 sum(v.received - v.returned - v.recognized) AS after,
                 coalesce(sum(v.received) FILTER (WHERE v.occurred_on >= ${from}::date), 0) AS received,
                 coalesce(sum(v.returned) FILTER (WHERE v.occurred_on >= ${from}::date), 0) AS returned,
                 coalesce(sum(v.recognized) FILTER (WHERE v.occurred_on >= ${from}::date), 0) AS recognized
            FROM sale_customer_events v
           WHERE v.unit_id = ANY(${ids}::uuid[]) AND v.occurred_on <= ${until}::date
           GROUP BY v.unit_id, v.sale_id)
        SELECT s.unit_id, sum(greatest(s.before, 0)) AS opening, sum(s.received) AS received,
               sum(s.returned) AS returned, sum(s.recognized) AS recognized,
               sum(greatest(-s.after, 0) - greatest(-s.before, 0)) AS receivable_change,
               sum(greatest(s.after, 0)) AS closing, sum(greatest(-s.after, 0)) AS receivable
          FROM s GROUP BY GROUPING SETS ((s.unit_id), ())`;
      const [expired] = await tx.$queryRaw<{ sales: number; amount: Num }[]>`
        SELECT count(*)::int AS sales, sum(b.net) AS amount
          FROM (${saleBalances(ids, until)}) b
          JOIN units u ON u.id = b.unit_id
          JOIN (${OPEN_DOSES}) d ON d.sale_id = b.sale_id
         WHERE b.net > 0 AND d.usable_until < (${this.clock.now()}::timestamptz AT TIME ZONE u.timezone)::date`;
      const total = rows.find((r) => r.unit_id === null);
      const of = new Map(rows.filter((r) => r.unit_id !== null).map((r) => [r.unit_id, r]));
      const empty: MovementRow = {
        opening: null,
        received: null,
        returned: null,
        recognized: null,
        receivable_change: null,
        closing: null,
        receivable: null,
      };
      return {
        month: query.month,
        until,
        total: movementOf(total ?? empty),
        units: units
          .filter((u) => of.has(u.id))
          .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
          .map((u) => ({
            ...movementOf(of.get(u.id)!),
            unit: { id: u.id, name: u.name },
            legalEntity: { id: u.legalEntityId, cnpj: u.legalEntityCnpj, name: u.legalEntityName },
          })),
        expired: { sales: expired?.sales ?? 0, amount: money(expired?.amount ?? null) },
      };
    });
  }

  async sales(auth: RequestAuth, query: CustomerAdvanceSaleQueryParsed): Promise<CustomerAdvanceSalePage> {
    const units = this.units(auth, query.unitId);
    const { until } = advancePeriod(query.month, units, this.clock.now());
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('customer_advances', owner, query.cursor) : null;
    if (after && !/^\d{4}-\d{2}-\d{2}$/.test(after.name)) throw invalidCursor();
    const ids = units.map((u) => u.id);
    const rows = await this.db.run(
      (tx) => tx.$queryRaw<
        {
          sale_id: string;
          number: bigint;
          unit_id: string;
          unit_name: string;
          customer_kind: 'person' | 'company';
          confirmed_on: Date;
          received: Num;
          returned: Num;
          recognized: Num;
          balance: Num;
          open_doses: number | null;
          usable_until: Date | null;
          expired: boolean;
        }[]
      >`
        WITH b AS MATERIALIZED (
          SELECT * FROM (${saleBalances(ids, until)}) t
           WHERE ${query.situation === 'receivable' ? sql`t.net < 0` : sql`t.net > 0`})
        SELECT * FROM (
          SELECT b.sale_id, s.number, u.id AS unit_id, u.name AS unit_name, s.customer_kind,
                 (s.confirmed_at AT TIME ZONE u.timezone)::date AS confirmed_on, b.received, b.returned, b.recognized,
                 abs(b.net) AS balance, d.doses AS open_doses, d.usable_until,
                 coalesce(d.usable_until < (${this.clock.now()}::timestamptz AT TIME ZONE u.timezone)::date, false)
                   AS expired
            FROM b
            JOIN sales s ON s.id = b.sale_id
            JOIN units u ON u.id = b.unit_id
            LEFT JOIN (${OPEN_DOSES}) d ON d.sale_id = b.sale_id) x
         WHERE (${query.situation !== 'expired'} OR x.expired)
           AND (${after?.name ?? null}::date IS NULL
                OR (x.confirmed_on, x.sale_id) > (${after?.name ?? null}::date, ${after?.id ?? null}::uuid))
         ORDER BY x.confirmed_on, x.sale_id
         LIMIT ${query.limit + 1}`,
    );
    const page = pageFrom(rows, query.limit, (last) =>
      this.cursors.encodeName('customer_advances', owner, { name: iso(last.confirmed_on), id: last.sale_id }),
    );
    return {
      items: page.items.map((r): CustomerAdvanceSale => ({
        sale: { id: r.sale_id, number: Number(r.number) },
        unit: { id: r.unit_id, name: r.unit_name },
        customerKind: r.customer_kind,
        confirmedOn: iso(r.confirmed_on),
        received: money(r.received),
        returned: money(r.returned),
        recognized: money(r.recognized),
        balance: money(r.balance),
        openDoses: r.open_doses ?? 0,
        usableUntil: r.usable_until ? iso(r.usable_until) : null,
        expired: r.expired,
      })),
      nextCursor: page.nextCursor,
    };
  }

  // ---------------------------------------------------------------- por cliente (0.86.0, ADR-0064)

  /** O dia mais adiantado entre as unidades: até ele, a soma dos fatos é o saldo de hoje. */
  private today(units: readonly AccessibleUnit[]): string {
    const now = this.clock.now();
    return units.map((u) => todayIn(u.timezone, now)).reduce((a, b) => (a > b ? a : b), todayIn('America/Maceio', now));
  }

  /** As unidades em que a pessoa também lê as vendas: só nelas o nome do cliente pessoa aparece. */
  private named(auth: RequestAuth, units: readonly AccessibleUnit[]): string[] {
    return units.filter((u) => hasAt(auth.grants, u.id, 'sales.read')).map((u) => u.id);
  }

  async customers(auth: RequestAuth, query: CustomerAdvanceCustomerSearchParsed): Promise<CustomerAdvanceCustomerPage> {
    const units = this.units(auth, query.unitId ?? undefined);
    const ids = units.map((u) => u.id);
    const named = this.named(auth, units);
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('customer_advance_customers', owner, query.cursor) : null;
    if (after && !/^\d+\.\d{2}$/.test(after.name)) throw invalidCursor();
    const text = plainText(query.search);
    const number = /^\d{1,9}$/.test(text) ? Number(text) : null;
    const now = this.clock.now();
    const rows = await this.db.run(
      (tx) => tx.$queryRaw<
        {
          customer_kind: CustomerKind;
          customer_id: string;
          sale_id: string;
          number: number;
          sales: number;
          unit_ids: string[];
          received: Num;
          returned: Num;
          recognized: Num;
          balance: Num;
          open_doses: number;
          usable_until: Date | null;
          expired: boolean;
          visible: boolean;
          full_name: string | null;
          social_name: string | null;
          corporate_name: string | null;
          trade_name: string | null;
        }[]
      >`
        WITH b AS MATERIALIZED (
          SELECT * FROM (${saleBalances(ids, this.today(units))}) t
           WHERE ${query.situation === 'receivable' ? sql`t.net < 0` : sql`t.net > 0`}),
        x AS (
          SELECT s.id, s.number, s.unit_id, s.confirmed_at, s.customer_kind,
                 coalesce(s.company_id, s.payer_person_id) AS customer_id, b.received, b.returned, b.recognized,
                 abs(b.net) AS balance, coalesce(d.doses, 0) AS doses, d.usable_until,
                 coalesce(d.usable_until < (${now}::timestamptz AT TIME ZONE u.timezone)::date, false) AS expired
            FROM b
            JOIN sales s ON s.id = b.sale_id
            JOIN units u ON u.id = b.unit_id
            LEFT JOIN (${OPEN_DOSES}) d ON d.sale_id = b.sale_id),
        g AS (
          SELECT x.customer_kind, x.customer_id,
                 (array_agg(x.id ORDER BY x.confirmed_at, x.id))[1] AS sale_id,
                 (array_agg(x.number ORDER BY x.confirmed_at, x.id))[1] AS number,
                 count(*)::int AS sales, array_agg(DISTINCT x.unit_id::text) AS unit_ids,
                 sum(x.received) AS received, sum(x.returned) AS returned, sum(x.recognized) AS recognized,
                 sum(x.balance) AS balance, sum(x.doses)::int AS open_doses, min(x.usable_until) AS usable_until,
                 bool_or(x.expired) AS expired,
                 x.customer_kind = 'company' OR bool_or(x.unit_id = ANY(${named}::uuid[])) AS visible,
                 bool_or(x.number = ${number}::int) AS found
            FROM x WHERE ${query.situation !== 'expired'} OR x.expired
           GROUP BY x.customer_kind, x.customer_id)
        SELECT g.*, p.full_name, p.social_name, c.corporate_name, c.trade_name
          FROM g
          LEFT JOIN patients p ON g.customer_kind = 'person' AND g.visible AND p.id = g.customer_id
          LEFT JOIN client_companies c ON g.customer_kind = 'company' AND c.id = g.customer_id
         WHERE (${text === ''} OR coalesce(g.found, false)
                OR position(${text} in ${plainSql(sql`concat_ws(' ', p.full_name, p.social_name)`)}) > 0
                OR position(${text} in ${plainSql(sql`concat_ws(' ', c.corporate_name, c.trade_name)`)}) > 0)
           AND (${after?.name ?? null}::numeric IS NULL
                OR (g.balance, g.customer_id) < (${after?.name ?? null}::numeric, ${after?.id ?? null}::uuid))
         ORDER BY g.balance DESC, g.customer_id DESC
         LIMIT ${query.limit + 1}`,
    );
    const page = pageFrom(rows, query.limit, (last) =>
      this.cursors.encodeName('customer_advance_customers', owner, { name: money(last.balance), id: last.customer_id }),
    );
    const unitName = new Map(units.map((u) => [u.id, u.name]));
    return {
      items: page.items.map((r): CustomerAdvanceCustomer => ({
        customer: {
          kind: r.customer_kind,
          id: r.customer_id,
          name: r.full_name
            ? displayNameOf({ fullName: r.full_name, socialName: r.social_name })
            : (r.trade_name ?? r.corporate_name),
        },
        sale: { id: r.sale_id, number: r.number },
        sales: r.sales,
        units: r.unit_ids
          .map((id) => ({ id, name: unitName.get(id) ?? '' }))
          .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
        received: money(r.received),
        returned: money(r.returned),
        recognized: money(r.recognized),
        balance: money(r.balance),
        openDoses: r.open_doses,
        usableUntil: r.usable_until ? iso(r.usable_until) : null,
        expired: r.expired,
      })),
      nextCursor: page.nextCursor,
    };
  }

  /** O extrato do cliente: cada fato com o saldo depois dele, e as doses que ainda vão usar o crédito. */
  async statement(
    auth: RequestAuth,
    kind: CustomerKind,
    id: string,
    unitId: string | undefined,
  ): Promise<CustomerAdvanceStatement> {
    const units = this.units(auth, unitId);
    const ids = units.map((u) => u.id);
    const unitName = new Map(units.map((u) => [u.id, u.name]));
    return this.db.run(async (tx) => {
      const sales = await tx.sale.findMany({
        where: {
          unitId: { in: ids },
          number: { not: null },
          ...(kind === 'company' ? { companyId: id } : { payerPersonId: id }),
        },
        select: { id: true, number: true, unitId: true },
      });
      const saleIds = sales.map((s) => s.id);
      const events = await tx.$queryRaw<
        {
          kind: string;
          ref_id: string;
          sale_id: string;
          occurred_on: Date;
          received: Num;
          returned: Num;
          recognized: Num;
        }[]
      >`
        SELECT v.kind, v.ref_id::text, v.sale_id::text, v.occurred_on, v.received, v.returned, v.recognized
          FROM sale_customer_events v
         WHERE v.sale_id = ANY(${saleIds}::uuid[])
         ORDER BY v.occurred_on, CASE v.kind WHEN 'payment' THEN 0 WHEN 'revenue' THEN 2 ELSE 1 END, v.ref_id`;
      if (events.length === 0) throw new ProblemException('resource.not_found');
      const sale = new Map(sales.map((s) => [s.id, s]));
      const refOf = (saleId: string) => ({ id: saleId, number: sale.get(saleId)!.number ?? 0 });
      const named = new Set(this.named(auth, units));
      const bySale = new Map<string, bigint>();
      const sum = { received: 0n, returned: 0n, recognized: 0n };
      let running = 0n;
      const entries = events.map((e) => {
        const recognized = cents(e.recognized);
        const amount = cents(e.received) - cents(e.returned) - recognized;
        sum.received += cents(e.received);
        sum.returned += cents(e.returned);
        sum.recognized += recognized;
        running += amount;
        bySale.set(e.sale_id, (bySale.get(e.sale_id) ?? 0n) + amount);
        const s = sale.get(e.sale_id)!;
        const event =
          e.kind === 'revenue' ? (recognized < 0n ? 'use_undone' : 'use') : (e.kind as CustomerAdvanceEvent);
        return {
          id: `${e.kind}:${e.ref_id}`,
          event,
          occurredOn: iso(e.occurred_on),
          sale: refOf(s.id),
          unit: { id: s.unitId, name: unitName.get(s.unitId) ?? '' },
          amount: centsToMoney(amount),
          balanceAfter: centsToMoney(running),
        };
      });
      const doses = await tx.$queryRaw<{ sale_id: string; amount: Num }[]>`
        SELECT e.sale_id::text, a.amount
          FROM dose_entitlements e
          JOIN sales s ON s.id = e.sale_id
          JOIN sale_items i ON i.id = e.sale_item_id
          CROSS JOIN LATERAL sale_dose_amounts(e.tenant_id, e.sale_id) a
         WHERE e.sale_id = ANY(${saleIds}::uuid[]) AND a.entitlement_id = e.id
           AND e.status NOT IN ('applied', 'cancelled')
         ORDER BY s.confirmed_at, s.id, i.id, e.dose_index, e.id
         LIMIT 100`;
      const left = new Map(bySale);
      const upcoming = doses.map((d) => {
        const before = left.get(d.sale_id) ?? 0n;
        const value = cents(d.amount);
        left.set(d.sale_id, before - value);
        return {
          sale: refOf(d.sale_id),
          amount: centsToMoney(value),
          balanceBefore: centsToMoney(before),
          balanceAfter: centsToMoney(before - value),
        };
      });
      const balances = [...bySale.values()];
      return {
        customer: {
          kind,
          id,
          name: await this.customerName(
            tx,
            kind,
            id,
            sales.some((s) => named.has(s.unitId)),
          ),
        },
        received: centsToMoney(sum.received),
        returned: centsToMoney(sum.returned),
        recognized: centsToMoney(sum.recognized),
        available: centsToMoney(balances.reduce((a, b) => (b > 0n ? a + b : a), 0n)),
        receivable: centsToMoney(balances.reduce((a, b) => (b < 0n ? a - b : a), 0n)),
        balance: centsToMoney(running),
        entries,
        upcoming,
      };
    });
  }

  private async customerName(
    tx: TenantTransactionClient,
    kind: CustomerKind,
    id: string,
    visible: boolean,
  ): Promise<string | null> {
    if (kind === 'company') {
      const c = await tx.clientCompany.findUnique({
        where: { id },
        select: { corporateName: true, tradeName: true },
      });
      return c ? (c.tradeName ?? c.corporateName) : null;
    }
    if (!visible) return null;
    const p = await tx.patient.findUnique({ where: { id }, select: { fullName: true, socialName: true } });
    return p ? displayNameOf(p) : null;
  }

  // ---------------------------------------------------------------- encontro de contas da empresa

  /**
   * O crédito da empresa abate uma fatura dela do mesmo CNPJ: uma baixa a receber e uma a pagar, ligadas, pela conta em trânsito,
   * que volta a zero. As regras da baixa comum valem inteiras, e o estorno de uma desfaz a outra.
   */
  async offset(auth: RequestAuth, client: ClientInfo, input: CustomerCreditOffsetInput): Promise<CustomerCreditOffset> {
    return this.db.run(async (tx) => {
      const refs = await tx.financeTitle.findMany({
        where: { id: { in: [input.creditTitleId, input.invoiceTitleId] } },
        select: { id: true, saleId: true },
      });
      // A ordem das travas da baixa: as vendas e, depois, os títulos.
      const saleIds = [...new Set(refs.flatMap((r) => (r.saleId ? [r.saleId] : [])))].sort();
      for (const saleId of saleIds) await tx.$queryRaw`SELECT id FROM sales WHERE id = ${saleId}::uuid FOR UPDATE`;
      await tx.$queryRaw`
        SELECT id FROM finance_titles WHERE id = ANY(${refs.map((r) => r.id)}::uuid[]) ORDER BY id FOR UPDATE`;
      const rows = await tx.financeTitle.findMany({ where: { id: { in: refs.map((r) => r.id) } } });
      const usable = (id: string, origin: string) => {
        const row = rows.find((r) => r.id === id);
        return row?.origin === origin && hasAt(auth.grants, row.unitId, 'finance.write') ? row : null;
      };
      const credit = usable(input.creditTitleId, 'sale_credit');
      if (!credit) throw fieldError('creditTitleId', 'Selecione um crédito de empresa em que você lança');
      const invoice = usable(input.invoiceTitleId, 'sale_invoice');
      if (!invoice) throw fieldError('invoiceTitleId', 'Selecione uma fatura em que você lança');
      if (!credit.companyId || invoice.companyId !== credit.companyId) {
        throw fieldError('invoiceTitleId', 'A fatura é de outra empresa');
      }
      if (invoice.legalEntityId !== credit.legalEntityId) {
        throw fieldError('invoiceTitleId', 'A fatura é de outro CNPJ da rede');
      }
      const openOf = (r: (typeof rows)[number]) =>
        (FINANCE_TITLE_OPEN_STATUSES as readonly string[]).includes(r.status)
          ? cents(r.netAmount ?? r.amount) - cents(r.settledAmount) - cents(r.writtenOffAmount)
          : 0n;
      const amount = moneyToCents(input.amount);
      const [creditLeft, invoiceLeft] = [openOf(credit), openOf(invoice)];
      const most = creditLeft < invoiceLeft ? creditLeft : invoiceLeft;
      if (amount > most) {
        throw new ProblemException('finance.settlement_exceeds_open', {
          errors: [{ path: 'amount', message: `O máximo é R$ ${centsToMoney(most).replace('.', ',')}` }],
        });
      }
      // A conta em trânsito do CNPJ nasce na primeira vez, como na sangria e no depósito (`finance_post`).
      await tx.$executeRaw`
        INSERT INTO finance_accounts (tenant_id, legal_entity_id, kind, name, name_key)
        VALUES (${auth.session.tenantId}::uuid, ${credit.legalEntityId}::uuid, 'transit', 'Em trânsito', 'em transito')
        ON CONFLICT (tenant_id, legal_entity_id) WHERE kind = 'transit' DO NOTHING`;
      const transit = await tx.financeAccount.findFirst({
        where: { legalEntityId: credit.legalEntityId, kind: 'transit', status: 'active' },
        select: { id: true },
      });
      if (!transit) throw new ProblemException('finance.account_inactive');
      const link = { id: randomUUID(), kind: 'credit_offset' } as const;
      const settledOn = iso(await unitToday(tx, invoice.unitId));
      const settle = (titleId: string) =>
        this.settlements.recordBatch(
          tx,
          auth,
          client,
          SettlementBatchCreateRequestSchema.parse({
            accountId: transit.id,
            settledOn,
            lines: [{ titleId, principal: centsToMoney(amount) }],
            reference: 'Encontro de contas',
          }),
          link,
        );
      // A entrada antes da saída: a conta em trânsito nunca fica negativa no meio do caminho.
      const received = await settle(invoice.id);
      await settle(credit.id);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: invoice.unitId,
          unitName: null,
          action: 'finance.credit_offset_recorded',
          entityType: 'settlement_batch',
          entityId: received.id,
          entityLabel: 'Encontro de contas da empresa',
          changes: {
            creditTitleId: credit.id,
            invoiceTitleId: invoice.id,
            amount: centsToMoney(amount),
            creditLeft: centsToMoney(creditLeft - amount),
            invoiceLeft: centsToMoney(invoiceLeft - amount),
          },
        },
        tx,
      );
      return this.offsetView(tx, received.id);
    });
  }

  /** Releitura para a idempotência: guarda só o id da baixa da fatura. */
  async getOffset(auth: RequestAuth, batchId: string): Promise<CustomerCreditOffset> {
    await this.settlements.getBatch(auth, batchId);
    return this.db.run((tx) => this.offsetView(tx, batchId));
  }

  private async offsetView(tx: TenantTransactionClient, batchId: string): Promise<CustomerCreditOffset> {
    const batch = await tx.financeSettlementBatch.findUniqueOrThrow({ where: { id: batchId } });
    const batches = await tx.financeSettlementBatch.findMany({
      where: { linkId: batch.linkId ?? batch.id },
      select: { id: true },
    });
    const lines = await tx.financeSettlement.findMany({
      where: { batchId: { in: batches.map((b) => b.id) } },
      select: { titleId: true },
    });
    const rows = await tx.financeTitle.findMany({ where: { id: { in: lines.map((l) => l.titleId) } } });
    const views = await this.titles.views(tx, rows);
    return {
      batchId,
      credit: views.find((t) => t.origin === 'sale_credit')!,
      invoice: views.find((t) => t.origin === 'sale_invoice')!,
      amount: money(batch.amount),
    };
  }
}
