import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  firstDayAfter,
  type IntercompanyBalance,
  type IntercompanyClosing,
  type IntercompanyClosingCreateSchema,
  type IntercompanyClosingListQueryParsed,
  type IntercompanyClosingPage,
  type IntercompanyClosingReverseSchema,
  type IntercompanyEntity,
  type IntercompanyEntry,
  type IntercompanyEntryKind,
  type IntercompanyEntryListQueryParsed,
  type IntercompanyEntryPage,
  type IntercompanyPair,
  type IntercompanyPosition,
  type IntercompanyPositionPair,
  type IntercompanySettings,
  type IntercompanySettingsUpdateSchema,
  type IntercompanySettlementInput,
  type IntercompanyTitleSide,
  moneyToCents,
  SettlementBatchCreateRequestSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import { seedFinanceSystemCategories } from '../../core/access/system-roles.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { LOT_SELECT, type LotRow, stampOf, todayIn, toLotRef, userNames } from '../stock/stock-views.js';
import { FinanceSettlementsService } from './finance-settlements.service.js';
import { intercompanyConfig } from './intercompany-ledger.js';

type SettingsInput = z.output<typeof IntercompanySettingsUpdateSchema>;
type ClosingInput = z.output<typeof IntercompanyClosingCreateSchema>;
type ReverseInput = z.output<typeof IntercompanyClosingReverseSchema>;

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
const dateOf = (d: Date): string => d.toISOString().slice(0, 10);
const dateColumn = (v: string): Date => new Date(`${v}T00:00:00Z`);
/** "AAAA-MM" da coluna DATE do primeiro dia do mês. */
const competenceOf = (d: Date): string => d.toISOString().slice(0, 7);
const m2 = (v: { toFixed(d: number): string }): string => v.toFixed(2);
const cents = (v: string): bigint => (v.startsWith('-') ? -moneyToCents(v.slice(1)) : moneyToCents(v));
const money = (c: bigint): string => (c < 0n ? `-${centsToMoney(-c)}` : centsToMoney(c));
/** MM/AAAA para os textos do título. */
const monthLabel = (competence: string): string => `${competence.slice(5, 7)}/${competence.slice(0, 4)}`;
const FALLBACK_TIMEZONE = 'America/Sao_Paulo';

const ENTRY_SELECT = {
  id: true,
  kind: true,
  reversesEntryId: true,
  creditorLegalEntityId: true,
  debtorLegalEntityId: true,
  creditorUnitId: true,
  debtorUnitId: true,
  transferLineId: true,
  lotId: true,
  doses: true,
  unitCost: true,
  feePerDose: true,
  amount: true,
  competence: true,
  occurredAt: true,
} as const satisfies Prisma.IntercompanyEntrySelect;
type EntryRow = Prisma.IntercompanyEntryGetPayload<{ select: typeof ENTRY_SELECT }>;

const CLOSING_SELECT = {
  id: true,
  number: true,
  competence: true,
  status: true,
  dueOn: true,
  note: true,
  closedAt: true,
  closedBy: true,
  reversedAt: true,
  reversedBy: true,
  reverseReason: true,
  version: true,
  pairs: true,
  _count: { select: { entries: true } },
} as const satisfies Prisma.IntercompanyClosingSelect;
type ClosingRow = Prisma.IntercompanyClosingGetPayload<{ select: typeof CLOSING_SELECT }>;

/** Uma linha em aberto, com o valor em centavos. */
interface OpenEntry {
  readonly id: string;
  readonly creditor: string;
  readonly debtor: string;
  readonly cents: bigint;
}

/** O saldo de um par já orientado (o credor recebe o líquido). */
interface PairTotal {
  readonly creditor: string;
  readonly debtor: string;
  readonly credit: bigint;
  readonly debit: bigint;
  readonly net: bigint;
  readonly entries: number;
}

/**
 * Saldo líquido por par de CNPJs (M10-7): soma o que cada lado deve ao outro e orienta o par pelo credor do líquido
 * (empate: o CNPJ de menor id fica como credor, com o líquido zero e sem título). Cada par fecha o próprio saldo.
 */
export function pairTotals(entries: readonly OpenEntry[]): PairTotal[] {
  const pairs = new Map<string, { a: string; b: string; aCredit: bigint; bCredit: bigint; n: number }>();
  for (const e of entries) {
    const [a, b] = e.creditor < e.debtor ? [e.creditor, e.debtor] : [e.debtor, e.creditor];
    const key = `${a}:${b}`;
    const p = pairs.get(key) ?? { a, b, aCredit: 0n, bCredit: 0n, n: 0 };
    if (e.creditor === a) p.aCredit += e.cents;
    else p.bCredit += e.cents;
    p.n += 1;
    pairs.set(key, p);
  }
  return [...pairs.values()]
    .sort((x, y) => (x.a === y.a ? x.b.localeCompare(y.b) : x.a.localeCompare(y.a)))
    .map((p) =>
      p.aCredit >= p.bCredit
        ? { creditor: p.a, debtor: p.b, credit: p.aCredit, debit: p.bCredit, net: p.aCredit - p.bCredit, entries: p.n }
        : { creditor: p.b, debtor: p.a, credit: p.bCredit, debit: p.aCredit, net: p.bCredit - p.aCredit, entries: p.n },
    );
}

/**
 * O acerto entre CNPJs da rede (M10c, ADR-0030): a chave da rede e a taxa, o extrato do razão do acerto, a prévia e o
 * fechamento mensal, que gera um título a pagar no devedor e um a receber no credor (M06), e o estorno do fechamento.
 * Tudo de rede, sem pessoa: as permissões vêm de vínculo de rede (o controlador confere, e o serviço de novo).
 */
@Injectable()
export class IntercompanyService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    private readonly settlements: FinanceSettlementsService,
  ) {}

  // ================================================================ configuração

  async settings(): Promise<IntercompanySettings> {
    return this.db.run((tx) => this.settingsView(tx));
  }

  async updateSettings(auth: RequestAuth, client: ClientInfo, input: SettingsInput): Promise<IntercompanySettings> {
    const network = new Set<string>(networkPermissions(auth.grants));
    // A chave é do Administrador; a taxa, do Financeiro (as duas de rede).
    if (input.crossEntityEnabled !== undefined && !network.has('admin.settings.manage')) {
      throw new ProblemException('access.forbidden');
    }
    if (input.feePerDose !== undefined && !network.has('finance.settings.manage')) {
      throw new ProblemException('access.forbidden');
    }
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      // A primeira gravação cria a linha: a trava da rede serializa duas primeiras gravações ao mesmo tempo.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:intercompany-settings:${tenantId}`}))`;
      const current = await intercompanyConfig(tx, 'update');
      if (current.version !== input.version) throw new ProblemException('resource.version_conflict');
      const after = {
        crossEntityEnabled: input.crossEntityEnabled ?? current.enabled,
        feePerDose: input.feePerDose !== undefined ? centsToMoney(moneyToCents(input.feePerDose)) : current.feePerDose,
      };
      const before = { crossEntityEnabled: current.enabled, feePerDose: current.feePerDose };
      if (current.version === 0) {
        await tx.intercompanySettings.create({
          data: {
            tenantId,
            crossEntityEnabled: after.crossEntityEnabled,
            feePerDose: after.feePerDose,
            updatedBy: auth.user.id,
          },
        });
      } else {
        await tx.intercompanySettings.update({
          where: { tenantId },
          data: {
            crossEntityEnabled: after.crossEntityEnabled,
            feePerDose: after.feePerDose,
            updatedBy: auth.user.id,
            version: { increment: 1 },
          },
        });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'intercompany.settings_changed',
          entityType: 'settings',
          entityId: tenantId,
          entityLabel: 'Acerto entre CNPJs',
          changes: { before, after },
        },
        tx,
      );
      return this.settingsView(tx);
    });
  }

  private async settingsView(tx: TenantTransactionClient): Promise<IntercompanySettings> {
    const config = await intercompanyConfig(tx);
    const names = await userNames(tx, [config.updatedBy]);
    return {
      crossEntityEnabled: config.enabled,
      feePerDose: config.feePerDose,
      version: config.version,
      updated: stampOf(names, config.updatedAt, config.updatedBy),
    };
  }

  // ================================================================ extrato

  async entries(auth: RequestAuth, query: IntercompanyEntryListQueryParsed): Promise<IntercompanyEntryPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('intercompany_entries', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.IntercompanyEntryWhereInput[] = [];
      if (query.competence) filters.push({ competence: dateColumn(`${query.competence}-01`) });
      if (query.legalEntityId) {
        filters.push({
          OR: [{ creditorLegalEntityId: query.legalEntityId }, { debtorLegalEntityId: query.legalEntityId }],
        });
      }
      if (query.otherLegalEntityId) {
        filters.push({
          OR: [{ creditorLegalEntityId: query.otherLegalEntityId }, { debtorLegalEntityId: query.otherLegalEntityId }],
        });
      }
      if (query.kind) filters.push({ kind: query.kind });
      if (query.open) {
        const active = { closing: { status: 'closed' } };
        filters.push(query.open === 'true' ? { closings: { none: active } } : { closings: { some: active } });
      }
      if (query.closingId) filters.push({ closings: { some: { closingId: query.closingId } } });
      if (after) filters.push({ id: { lt: after.id } });
      const rows = await tx.intercompanyEntry.findMany({
        where: { AND: filters },
        select: ENTRY_SELECT,
        orderBy: [{ id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('intercompany_entries', owner, { name: '', id: last.id }),
      );
      return { items: await this.entryViews(tx, page.items), nextCursor: page.nextCursor };
    });
  }

  private async entryViews(tx: TenantTransactionClient, rows: readonly EntryRow[]): Promise<IntercompanyEntry[]> {
    if (rows.length === 0) return [];
    const entityIds = rows.flatMap((r) => [r.creditorLegalEntityId, r.debtorLegalEntityId]);
    const unitIds = rows.flatMap((r) => [r.creditorUnitId, r.debtorUnitId]);
    const lineIds = rows.flatMap((r) => (r.transferLineId ? [r.transferLineId] : []));
    const [entities, units, lots, lines, links] = await Promise.all([
      this.entities(tx, entityIds),
      this.unitNames(tx, unitIds),
      tx.stockLot.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.lotId))] } }, select: LOT_SELECT }),
      lineIds.length
        ? tx.stockTransferLine.findMany({
            where: { id: { in: lineIds } },
            select: { id: true, transfer: { select: { number: true } } },
          })
        : Promise.resolve([]),
      tx.intercompanyClosingEntry.findMany({
        where: { entryId: { in: rows.map((r) => r.id) }, closing: { status: 'closed' } },
        select: { entryId: true, closing: { select: { id: true, number: true } } },
      }),
    ]);
    const lotOf = new Map<string, LotRow>(lots.map((l) => [l.id, l]));
    const transferOf = new Map(lines.map((l) => [l.id, l.transfer.number]));
    const closingOf = new Map(links.map((l) => [l.entryId, l.closing]));
    const party = (entityId: string, unitId: string) => ({
      ...entities.get(entityId)!,
      unit: { id: unitId, name: units.get(unitId) ?? '' },
    });
    return rows.map((r) => {
      const lot = lotOf.get(r.lotId)!;
      return {
        id: r.id,
        kind: r.kind as IntercompanyEntryKind,
        reversal: r.reversesEntryId !== null,
        reversesEntryId: r.reversesEntryId,
        competence: competenceOf(r.competence),
        occurredAt: r.occurredAt.toISOString(),
        creditor: party(r.creditorLegalEntityId, r.creditorUnitId),
        debtor: party(r.debtorLegalEntityId, r.debtorUnitId),
        lot: toLotRef(lot),
        vaccineName: lot.product.vaccine.name,
        doses: r.doses,
        unitCost: r.unitCost.toFixed(4),
        feePerDose: m2(r.feePerDose),
        amount: m2(r.amount),
        transferNumber: r.transferLineId ? (transferOf.get(r.transferLineId) ?? null) : null,
        closing: closingOf.get(r.id) ?? null,
      };
    });
  }

  // ================================================================ prévia

  async balance(competence: string): Promise<IntercompanyBalance> {
    return this.db.run(async (tx) => {
      const [monthEnded, closing, open] = await Promise.all([
        this.monthEnded(tx, competence),
        this.activeClosing(tx, competence),
        this.openEntries(tx, competence),
      ]);
      const totals = pairTotals(open);
      const entities = await this.entities(
        tx,
        totals.flatMap((p) => [p.creditor, p.debtor]),
      );
      return {
        competence,
        monthEnded,
        closing,
        entries: open.length,
        pairs: totals.map((p) => this.pairView(p, entities)),
        closable: monthEnded && closing === null && open.length > 0,
      };
    });
  }

  // ================================================================ quem deve a quem (0.86.0, ADR-0064)

  /**
   * O que cada CNPJ deve ao outro hoje: as linhas ainda fora de um fechamento e o que falta pagar dos fechamentos. Um lado baixado
   * sozinho já não é dívida: aparece à parte, como registro que falta no outro lado.
   */
  async position(): Promise<IntercompanyPosition> {
    return this.db.run(async (tx) => {
      const open = await tx.$queryRaw<
        { creditor: string; debtor: string; kind: string; n: number; doses: number; amount: string; since: Date }[]
      >`
        SELECT e.creditor_legal_entity_id AS creditor, e.debtor_legal_entity_id AS debtor, e.kind, count(*)::int AS n,
               sum(e.doses)::int AS doses, sum(e.amount)::text AS amount, min(e.competence) AS since
          FROM intercompany_entries e
         WHERE NOT EXISTS (
           SELECT 1 FROM intercompany_closing_entries x
             JOIN intercompany_closings c ON c.tenant_id = x.tenant_id AND c.id = x.closing_id
            WHERE x.tenant_id = e.tenant_id AND x.entry_id = e.id AND c.status = 'closed')
         GROUP BY 1, 2, 3`;
      const closings = await tx.intercompanyClosing.findMany({
        where: { status: 'closed' },
        select: { id: true, number: true, competence: true, dueOn: true, pairs: true },
        orderBy: { number: 'asc' },
      });
      const sides = await this.titleSides(
        tx,
        closings.flatMap((c) => c.pairs.flatMap((p) => [p.receivableTitleId, p.payableTitleId])),
      );
      const units = await this.unitNames(
        tx,
        closings.flatMap((c) => c.pairs.flatMap((p) => [p.creditorUnitId, p.debtorUnitId])),
      );

      type Source = { entries: number; doses: number; amount: bigint };
      type Pair = {
        a: string;
        b: string;
        /** O que `a` deve a `b`, com sinal. */
        dose: Source;
        transfer: Source;
        since: string | null;
        closings: { row: (typeof closings)[number]; pair: (typeof closings)[number]['pairs'][number]; sign: bigint }[];
      };
      const pairs = new Map<string, Pair>();
      const pairOf = (x: string, y: string): Pair => {
        const [a, b] = x < y ? [x, y] : [y, x];
        const key = `${a}:${b}`;
        const found = pairs.get(key) ?? {
          a,
          b,
          dose: { entries: 0, doses: 0, amount: 0n },
          transfer: { entries: 0, doses: 0, amount: 0n },
          since: null,
          closings: [],
        };
        pairs.set(key, found);
        return found;
      };
      for (const e of open) {
        const p = pairOf(e.creditor, e.debtor);
        const sign = e.debtor === p.a ? 1n : -1n;
        const source = e.kind === 'transfer' ? p.transfer : p.dose;
        source.entries += e.n;
        source.doses += Number(sign) * e.doses;
        source.amount += sign * cents(e.amount);
        const month = competenceOf(e.since);
        if (p.since === null || month < p.since) p.since = month;
      }
      const leftOf = (pair: (typeof closings)[number]['pairs'][number]) => {
        const receivable = cents(sides.get(pair.receivableTitleId ?? '')?.openAmount ?? '0.00');
        const payable = cents(sides.get(pair.payableTitleId ?? '')?.openAmount ?? '0.00');
        return { receivable, payable, open: receivable < payable ? receivable : payable };
      };
      for (const row of closings) {
        for (const pair of row.pairs) {
          const left = leftOf(pair);
          if (left.receivable === 0n && left.payable === 0n) continue;
          const p = pairOf(pair.creditorLegalEntityId, pair.debtorLegalEntityId);
          p.closings.push({ row, pair, sign: pair.debtorLegalEntityId === p.a ? 1n : -1n });
        }
      }
      const entities = await this.entities(
        tx,
        [...pairs.values()].flatMap((p) => [p.a, p.b]),
      );
      const views = [...pairs.values()].map((p): IntercompanyPositionPair => {
        const toClose = p.dose.amount + p.transfer.amount;
        const total = p.closings.reduce((sum, c) => sum + c.sign * leftOf(c.pair).open, toClose);
        // Positivo: `a` deve a `b`. Negativo: os papéis e os sinais se invertem.
        const turn = total < 0n ? -1n : 1n;
        const [debtor, creditor] = total < 0n ? [p.b, p.a] : [p.a, p.b];
        const source = (x: Source) => ({
          entries: x.entries,
          doses: Number(turn) * x.doses + 0,
          amount: money(turn * x.amount),
        });
        return {
          debtor: entities.get(debtor)!,
          creditor: entities.get(creditor)!,
          total: money(turn * total),
          toClose: {
            amount: money(turn * toClose),
            dose: source(p.dose),
            transfer: source(p.transfer),
            since: p.since,
          },
          closings: p.closings.map(({ row, pair, sign }) => {
            const left = leftOf(pair);
            return {
              id: row.id,
              number: row.number,
              competence: competenceOf(row.competence),
              dueOn: dateOf(row.dueOn),
              netAmount: money(turn * sign * cents(m2(pair.netAmount))),
              open: money(turn * sign * left.open),
              unmatched:
                left.receivable === left.payable
                  ? null
                  : left.receivable > left.payable
                    ? { side: 'receivable', amount: money(left.receivable - left.payable) }
                    : { side: 'payable', amount: money(left.payable - left.receivable) },
              debtorUnit: { id: pair.debtorUnitId, name: units.get(pair.debtorUnitId) ?? '' },
              creditorUnit: { id: pair.creditorUnitId, name: units.get(pair.creditorUnitId) ?? '' },
            };
          }),
        };
      });
      const size = (p: IntercompanyPositionPair) => cents(p.total);
      views.sort((x, y) =>
        size(y) > size(x) ? 1 : size(y) < size(x) ? -1 : x.debtor.name.localeCompare(y.debtor.name),
      );
      return { asOf: this.clock.now().toISOString(), pairs: views };
    });
  }

  /** Como está cada conta do acerto e o que falta nela. */
  private async titleSides(
    tx: TenantTransactionClient,
    ids: readonly (string | null)[],
  ): Promise<Map<string, IntercompanyTitleSide>> {
    const rows = await tx.financeTitle.findMany({
      where: { id: { in: [...new Set(ids.filter((x): x is string => x !== null))] } },
      select: { id: true, direction: true, status: true, amount: true, settledAmount: true, writtenOffAmount: true },
    });
    return new Map(
      rows.map((r) => [
        r.id,
        {
          titleId: r.id,
          status: r.status as IntercompanyTitleSide['status'],
          openAmount:
            r.status === 'cancelled'
              ? '0.00'
              : money(cents(m2(r.amount)) - cents(m2(r.settledAmount)) - cents(m2(r.writtenOffAmount))),
          blocked: r.status === 'to_review' || (r.direction === 'payable' && r.status === 'open'),
        },
      ]),
    );
  }

  /**
   * O acerto pago e recebido numa operação só (ADR-0064): uma baixa em cada CNPJ, com o mesmo valor e no mesmo dia, ligadas. A conta a
   * pagar continua precisando da conferência e da aprovação de outra pessoa.
   */
  async settle(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: IntercompanySettlementInput,
  ): Promise<IntercompanyClosing> {
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:intercompany-closing:${tenantId}`}))`;
      const closing = await tx.intercompanyClosing.findUnique({ where: { id }, select: CLOSING_SELECT });
      if (!closing) throw new ProblemException('resource.not_found');
      if (closing.status !== 'closed') throw new ProblemException('intercompany.closing_state');
      const pair = closing.pairs.find(
        (p) =>
          p.creditorLegalEntityId === input.creditorLegalEntityId &&
          p.debtorLegalEntityId === input.debtorLegalEntityId,
      );
      if (!pair?.receivableTitleId || !pair.payableTitleId) {
        throw fieldError('debtorLegalEntityId', 'Estes CNPJs não têm saldo a pagar neste acerto');
      }
      const [receivableId, payableId] = [pair.receivableTitleId, pair.payableTitleId];
      await tx.$queryRaw`
        SELECT id FROM finance_titles WHERE id = ANY(${[receivableId, payableId]}::uuid[]) ORDER BY id FOR UPDATE`;
      const sides = await this.titleSides(tx, [receivableId, payableId]);
      const [receivable, payable] = [
        cents(sides.get(receivableId)!.openAmount),
        cents(sides.get(payableId)!.openAmount),
      ];
      const most = receivable < payable ? receivable : payable;
      if (moneyToCents(input.amount) > most) {
        throw new ProblemException('finance.settlement_exceeds_open', {
          errors: [{ path: 'amount', message: `Falta acertar R$ ${centsToMoney(most).replace('.', ',')}` }],
        });
      }
      const link = { id: randomUUID(), kind: 'intercompany' } as const;
      const side = async (titleId: string, accountId: string, field: 'debtorAccountId' | 'creditorAccountId') => {
        try {
          return await this.settlements.recordBatch(
            tx,
            auth,
            client,
            SettlementBatchCreateRequestSchema.parse({
              accountId,
              settledOn: input.settledOn,
              lines: [{ titleId, principal: input.amount }],
              reference: input.reference ?? `Acerto nº ${String(closing.number)}`,
            }),
            link,
          );
        } catch (error) {
          // A recusa aponta para o campo desta tela: a baixa não conhece os dois lados.
          if (error instanceof ProblemException && error.errors) {
            const path = (p: string) => (p === 'accountId' ? field : p === 'settledOn' ? p : 'amount');
            throw new ProblemException(error.code, {
              ...(error.detail === undefined ? {} : { detail: error.detail }),
              errors: error.errors.map((e) => ({ path: path(e.path), message: e.message })),
            });
          }
          throw error;
        }
      };
      const paid = await side(payableId, input.debtorAccountId, 'debtorAccountId');
      const received = await side(receivableId, input.creditorAccountId, 'creditorAccountId');
      const competence = competenceOf(closing.competence);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'intercompany.settled',
          entityType: 'intercompany_closing',
          entityId: id,
          entityLabel: `Acerto nº ${String(closing.number)} (${monthLabel(competence)})`,
          changes: {
            number: closing.number,
            creditorLegalEntityId: input.creditorLegalEntityId,
            debtorLegalEntityId: input.debtorLegalEntityId,
            amount: input.amount,
            settledOn: input.settledOn,
            batchIds: [paid.id, received.id],
          },
        },
        tx,
      );
      return this.closingView(tx, auth, id);
    });
  }

  // ================================================================ fechamento

  async close(auth: RequestAuth, client: ClientInfo, input: ClosingInput): Promise<IntercompanyClosing> {
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      // Um fechamento (ou estorno) por vez na rede: as linhas em aberto não entram em dois fechamentos.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:intercompany-closing:${tenantId}`}))`;
      if (!(await this.monthEnded(tx, input.competence))) throw new ProblemException('intercompany.month_open');
      if (await this.activeClosing(tx, input.competence)) throw new ProblemException('intercompany.already_closed');
      const now = this.clock.now();
      const timezones = await this.timezones(tx);
      const latestToday = timezones
        .map((tz) => todayIn(tz, now))
        .sort()
        .at(-1)!;
      if (input.dueOn < latestToday) throw fieldError('dueOn', 'O vencimento é hoje ou depois');
      const open = await this.openEntries(tx, input.competence);
      if (open.length === 0) throw new ProblemException('intercompany.nothing_to_close');
      const totals = pairTotals(open);
      const entityIds = [...new Set(totals.flatMap((p) => [p.creditor, p.debtor]))];
      const [entities, unitOf] = await Promise.all([this.entities(tx, entityIds), this.titleUnits(tx, entityIds)]);
      const categories = await this.categories(tx, tenantId);
      const [next] = await tx.$queryRaw<
        { n: number }[]
      >`SELECT coalesce(max(number), 0)::int + 1 AS n FROM intercompany_closings`;
      const number = next?.n ?? 1;

      const closing = await tx.intercompanyClosing.create({
        data: {
          tenantId,
          number,
          competence: dateColumn(`${input.competence}-01`),
          status: 'closed',
          dueOn: dateColumn(input.dueOn),
          note: input.note ?? null,
          closedAt: now,
          closedBy: auth.user.id,
        },
        select: { id: true },
      });
      // As linhas primeiro: a guarda do par confere as somas com as linhas ligadas.
      await tx.intercompanyClosingEntry.createMany({
        data: open.map((e) => ({ tenantId, closingId: closing.id, entryId: e.id })),
      });
      const titleIds: string[] = [];
      for (const p of totals) {
        let receivableTitleId: string | null = null;
        let payableTitleId: string | null = null;
        if (p.net > 0n) {
          const creditor = entities.get(p.creditor)!;
          const debtor = entities.get(p.debtor)!;
          const common = {
            tenantId,
            origin: 'intercompany',
            intercompanyClosingId: closing.id,
            counterpartyKind: 'legal_entity',
            documentNumber: `Acerto nº ${String(number)}`,
            dueOn: dateColumn(input.dueOn),
            amount: centsToMoney(p.net),
            createdBy: auth.user.id,
          };
          const receivable = await tx.financeTitle.create({
            data: {
              ...common,
              direction: 'receivable',
              unitId: unitOf.get(p.creditor)!.id,
              legalEntityId: p.creditor,
              counterpartyLegalEntityId: p.debtor,
              counterpartyName: debtor.name,
              description: `Acerto entre CNPJs · ${monthLabel(input.competence)} · a receber de ${debtor.name}`.slice(
                0,
                300,
              ),
              categoryId: categories.income,
              issuedOn: dateColumn(todayIn(unitOf.get(p.creditor)!.timezone, now)),
              status: 'open',
            },
            select: { id: true },
          });
          // A pagar: "a conferir" e com a aprovação de outra pessoa antes da baixa (decisão 12 do M06).
          const payable = await tx.financeTitle.create({
            data: {
              ...common,
              direction: 'payable',
              unitId: unitOf.get(p.debtor)!.id,
              legalEntityId: p.debtor,
              counterpartyLegalEntityId: p.creditor,
              counterpartyName: creditor.name,
              description: `Acerto entre CNPJs · ${monthLabel(input.competence)} · a pagar a ${creditor.name}`.slice(
                0,
                300,
              ),
              categoryId: categories.expense,
              issuedOn: dateColumn(todayIn(unitOf.get(p.debtor)!.timezone, now)),
              status: 'to_review',
            },
            select: { id: true },
          });
          receivableTitleId = receivable.id;
          payableTitleId = payable.id;
          titleIds.push(receivable.id, payable.id);
        }
        await tx.intercompanyClosingPair.create({
          data: {
            tenantId,
            closingId: closing.id,
            creditorLegalEntityId: p.creditor,
            debtorLegalEntityId: p.debtor,
            creditorUnitId: unitOf.get(p.creditor)!.id,
            debtorUnitId: unitOf.get(p.debtor)!.id,
            creditAmount: money(p.credit),
            debitAmount: money(p.debit),
            netAmount: centsToMoney(p.net),
            entries: p.entries,
            receivableTitleId,
            payableTitleId,
          },
        });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'intercompany.closed',
          entityType: 'intercompany_closing',
          entityId: closing.id,
          entityLabel: `Acerto nº ${String(number)} (${monthLabel(input.competence)})`,
          changes: {
            number,
            competence: input.competence,
            dueOn: input.dueOn,
            entries: open.length,
            pairs: totals.map((p) => ({
              creditorLegalEntityId: p.creditor,
              debtorLegalEntityId: p.debtor,
              netAmount: centsToMoney(p.net),
            })),
            titleIds,
          },
        },
        tx,
      );
      return this.closingView(tx, auth, closing.id);
    });
  }

  async reverse(auth: RequestAuth, client: ClientInfo, id: string, input: ReverseInput): Promise<IntercompanyClosing> {
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:intercompany-closing:${tenantId}`}))`;
      await tx.$queryRaw`SELECT id FROM intercompany_closings WHERE id = ${id}::uuid FOR UPDATE`;
      const closing = await tx.intercompanyClosing.findUnique({ where: { id }, select: CLOSING_SELECT });
      if (!closing) throw new ProblemException('resource.not_found');
      if (closing.version !== input.version) throw new ProblemException('resource.version_conflict');
      if (closing.status !== 'closed') throw new ProblemException('intercompany.closing_state');
      if (closing.closedBy === auth.user.id) throw new ProblemException('intercompany.self_reversal');
      await tx.$queryRaw`
        SELECT id FROM finance_titles WHERE intercompany_closing_id = ${id}::uuid ORDER BY id FOR UPDATE`;
      const titles = await tx.financeTitle.findMany({
        where: { intercompanyClosingId: id },
        select: { id: true, status: true, settledAmount: true, writtenOffAmount: true },
        orderBy: { id: 'asc' },
      });
      const settled = titles.some(
        (t) =>
          cents(m2(t.settledAmount)) > 0n ||
          cents(m2(t.writtenOffAmount)) > 0n ||
          !['to_review', 'open', 'approved', 'cancelled'].includes(t.status),
      );
      if (settled) throw new ProblemException('intercompany.closing_settled');
      const now = this.clock.now();
      for (const t of titles) {
        if (t.status === 'cancelled') continue;
        await tx.financeTitle.update({
          where: { id: t.id },
          data: {
            status: 'cancelled',
            cancelledAt: now,
            cancelledBy: auth.user.id,
            cancelReason: `Acerto estornado: ${input.reason}`.slice(0, 300),
            version: { increment: 1 },
          },
        });
      }
      await tx.intercompanyClosing.update({
        where: { id },
        data: {
          status: 'reversed',
          reversedAt: now,
          reversedBy: auth.user.id,
          reverseReason: input.reason,
          version: { increment: 1 },
        },
      });
      const competence = competenceOf(closing.competence);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'intercompany.closing_reversed',
          entityType: 'intercompany_closing',
          entityId: id,
          entityLabel: `Acerto nº ${String(closing.number)} (${monthLabel(competence)})`,
          changes: { number: closing.number, competence, reason: input.reason, titleIds: titles.map((t) => t.id) },
        },
        tx,
      );
      return this.closingView(tx, auth, id);
    });
  }

  async closings(auth: RequestAuth, query: IntercompanyClosingListQueryParsed): Promise<IntercompanyClosingPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('intercompany_closings', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.IntercompanyClosingWhereInput[] = [];
      if (query.status) filters.push({ status: query.status });
      if (after) filters.push({ id: { lt: after.id } });
      const rows = await tx.intercompanyClosing.findMany({
        where: { AND: filters },
        select: CLOSING_SELECT,
        orderBy: [{ id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('intercompany_closings', owner, { name: '', id: last.id }),
      );
      return { items: await this.closingViews(tx, auth, page.items), nextCursor: page.nextCursor };
    });
  }

  async closingById(auth: RequestAuth, id: string): Promise<IntercompanyClosing> {
    return this.db.run((tx) => this.closingView(tx, auth, id));
  }

  // ================================================================ apoio

  /** O mês terminou em todos os fusos das unidades da rede (o primeiro dia do mês seguinte já chegou em todas). */
  private async monthEnded(tx: TenantTransactionClient, competence: string): Promise<boolean> {
    const next = firstDayAfter(competence);
    const now = this.clock.now();
    return (await this.timezones(tx)).every((tz) => todayIn(tz, now) >= next);
  }

  private async timezones(tx: TenantTransactionClient): Promise<string[]> {
    const rows = await tx.unit.findMany({ distinct: ['timezone'], select: { timezone: true } });
    return rows.length ? rows.map((r) => r.timezone) : [FALLBACK_TIMEZONE];
  }

  private async activeClosing(
    tx: TenantTransactionClient,
    competence: string,
  ): Promise<{ id: string; number: number } | null> {
    return tx.intercompanyClosing.findFirst({
      where: { competence: dateColumn(`${competence}-01`), status: 'closed' },
      select: { id: true, number: true },
    });
  }

  /** As linhas até o mês que não estão num fechamento valendo, com o valor em centavos (uma consulta só). */
  private async openEntries(tx: TenantTransactionClient, competence: string): Promise<OpenEntry[]> {
    const rows = await tx.$queryRaw<{ id: string; creditor: string; debtor: string; amount: string }[]>`
      SELECT e.id, e.creditor_legal_entity_id AS creditor, e.debtor_legal_entity_id AS debtor, e.amount::text AS amount
        FROM intercompany_entries e
       WHERE e.competence <= ${`${competence}-01`}::date
         AND NOT EXISTS (
           SELECT 1 FROM intercompany_closing_entries x
             JOIN intercompany_closings c ON c.tenant_id = x.tenant_id AND c.id = x.closing_id
            WHERE x.tenant_id = e.tenant_id AND x.entry_id = e.id AND c.status = 'closed')
       ORDER BY e.id`;
    return rows.map((r) => ({ id: r.id, creditor: r.creditor, debtor: r.debtor, cents: cents(r.amount) }));
  }

  /** A unidade ativa mais antiga de cada CNPJ, onde entram os títulos (pergunta Q2 do ADR-0030). */
  private async titleUnits(
    tx: TenantTransactionClient,
    entityIds: readonly string[],
  ): Promise<Map<string, { id: string; timezone: string }>> {
    const units = await tx.unit.findMany({
      where: { legalEntityId: { in: [...entityIds] }, status: 'active' },
      select: { id: true, legalEntityId: true, timezone: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const out = new Map<string, { id: string; timezone: string }>();
    for (const u of units) if (!out.has(u.legalEntityId)) out.set(u.legalEntityId, u);
    if (entityIds.some((id) => !out.has(id))) throw new ProblemException('intercompany.no_unit');
    return out;
  }

  /** As categorias do sistema do acerto (criadas se a rede ainda não as tiver). */
  private async categories(
    tx: TenantTransactionClient,
    tenantId: string,
  ): Promise<{ income: string; expense: string }> {
    await seedFinanceSystemCategories(tx, tenantId);
    const rows = await tx.financeCategory.findMany({
      where: { systemKey: { in: ['intercompany_income', 'intercompany_expense'] } },
      select: { id: true, systemKey: true },
    });
    const income = rows.find((r) => r.systemKey === 'intercompany_income')?.id;
    const expense = rows.find((r) => r.systemKey === 'intercompany_expense')?.id;
    if (!income || !expense) throw new Error('categorias do acerto entre CNPJs ausentes');
    return { income, expense };
  }

  private async entities(
    tx: TenantTransactionClient,
    ids: readonly string[],
  ): Promise<Map<string, IntercompanyEntity>> {
    const rows = await tx.legalEntity.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, corporateName: true, tradeName: true, cnpj: true },
    });
    return new Map(
      rows.map((r) => [r.id, { legalEntityId: r.id, name: r.tradeName ?? r.corporateName, cnpj: r.cnpj }]),
    );
  }

  private async unitNames(tx: TenantTransactionClient, ids: readonly string[]): Promise<Map<string, string>> {
    const rows = await tx.unit.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true } });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private pairView(
    p: { creditor: string; debtor: string; credit: bigint; debit: bigint; net: bigint; entries: number },
    entities: ReadonlyMap<string, IntercompanyEntity>,
  ): IntercompanyPair {
    return {
      creditor: entities.get(p.creditor)!,
      debtor: entities.get(p.debtor)!,
      creditAmount: money(p.credit),
      debitAmount: money(p.debit),
      netAmount: centsToMoney(p.net),
      entries: p.entries,
    };
  }

  private async closingView(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<IntercompanyClosing> {
    const row = await tx.intercompanyClosing.findUnique({ where: { id }, select: CLOSING_SELECT });
    if (!row) throw new ProblemException('resource.not_found');
    return (await this.closingViews(tx, auth, [row]))[0]!;
  }

  private async closingViews(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    rows: readonly ClosingRow[],
  ): Promise<IntercompanyClosing[]> {
    if (rows.length === 0) return [];
    const pairs = rows.flatMap((r) => r.pairs);
    const [entities, units, names] = await Promise.all([
      this.entities(
        tx,
        pairs.flatMap((p) => [p.creditorLegalEntityId, p.debtorLegalEntityId]),
      ),
      this.unitNames(
        tx,
        pairs.flatMap((p) => [p.creditorUnitId, p.debtorUnitId]),
      ),
      userNames(
        tx,
        rows.flatMap((r) => [r.closedBy, r.reversedBy]),
      ),
    ]);
    const sides = await this.titleSides(
      tx,
      pairs.flatMap((p) => [p.receivableTitleId, p.payableTitleId]),
    );
    const canApprove = networkPermissions(auth.grants).includes('finance.approve');
    return rows.map((r) => {
      const reversed = stampOf(names, r.reversedAt, r.reversedBy);
      return {
        id: r.id,
        number: r.number,
        competence: competenceOf(r.competence),
        status: r.status as IntercompanyClosing['status'],
        dueOn: dateOf(r.dueOn),
        note: r.note,
        entries: r._count.entries,
        pairs: [...r.pairs]
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((p) => ({
            ...this.pairView(
              {
                creditor: p.creditorLegalEntityId,
                debtor: p.debtorLegalEntityId,
                credit: cents(m2(p.creditAmount)),
                debit: cents(m2(p.debitAmount)),
                net: cents(m2(p.netAmount)),
                entries: p.entries,
              },
              entities,
            ),
            creditorUnit: { id: p.creditorUnitId, name: units.get(p.creditorUnitId) ?? '' },
            debtorUnit: { id: p.debtorUnitId, name: units.get(p.debtorUnitId) ?? '' },
            receivableTitleId: p.receivableTitleId,
            payableTitleId: p.payableTitleId,
            receivable: sides.get(p.receivableTitleId ?? '') ?? null,
            payable: sides.get(p.payableTitleId ?? '') ?? null,
          })),
        closed: stampOf(names, r.closedAt, r.closedBy)!,
        reversed: reversed ? { ...reversed, reason: r.reverseReason ?? '' } : null,
        version: r.version,
        can: { reverse: r.status === 'closed' && canApprove && r.closedBy !== auth.user.id },
      };
    });
  }
}
