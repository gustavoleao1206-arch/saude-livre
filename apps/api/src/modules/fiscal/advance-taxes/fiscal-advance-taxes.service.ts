import { Injectable } from '@nestjs/common';
import {
  addAdvanceTax,
  type AdvanceTax,
  type AdvanceTaxDay,
  advanceTaxDebit,
  advanceTaxMovements,
  centsToMoney,
  type FiscalAdvanceTaxes,
  type FiscalAdvanceTaxQuery,
  type FiscalAdvanceTaxSalePage,
  type FiscalAdvanceTaxSaleQueryParsed,
  type FiscalAdvanceTaxSummary,
  isFiscalTestYear,
  moneyToCents,
} from '@sl/contracts';
import type { AccessibleUnit, RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import { CursorCodec, invalidCursor, pageFrom } from '../../../core/pagination/cursor.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { advancePeriod } from '../../finance/customer-advances.js';
import { hasAt } from '../../purchases/purchase-rules.js';
import { noteTaxes, taxRuleBook } from '../fiscal-content.js';

type TaxOf = (cents: bigint, on: string) => AdvanceTax | null;
interface EventRow {
  readonly sale_id: string;
  readonly legal_entity_id: string;
  /** Os dias em texto (AAAA-MM-DD) e os valores em centavos: são dezenas de milhares de linhas. */
  readonly occurred_on: string;
  readonly tax_on: string | null;
  readonly net_cents: bigint;
  readonly recognized_cents: bigint;
}
const NONE: AdvanceTax = { cbsCents: 0n, ibsCents: 0n };

/** O mês de uma venda ou a soma das vendas de um CNPJ, em centavos. */
class MonthTotals {
  private advancedCents = 0n;
  private suppliedCents = 0n;
  private offsetCents = 0n;
  private cancelledCents = 0n;
  private balanceCents = 0n;
  private withoutRuleCents = 0n;
  private advanced = NONE;
  private supplied = NONE;
  private offset = NONE;
  private cancelled = NONE;
  private overpaid = NONE;
  private balance = NONE;

  /** Uma venda inteira: os movimentos a partir de `from` e a posição no fim. */
  add(days: readonly AdvanceTaxDay[], taxOf: TaxOf, from: string): this {
    const { movements, position } = advanceTaxMovements(days, taxOf);
    for (const m of movements.filter((x) => x.on >= from)) {
      this.advancedCents += m.advancedCents;
      this.suppliedCents += m.suppliedCents;
      this.offsetCents += m.offsetCents;
      this.cancelledCents += m.cancelledCents;
      this.withoutRuleCents += m.withoutRuleCents;
      this.advanced = addAdvanceTax(this.advanced, m.advanced);
      this.supplied = addAdvanceTax(this.supplied, m.supplied);
      this.offset = addAdvanceTax(this.offset, m.offset);
      this.cancelled = addAdvanceTax(this.cancelled, m.cancelled);
      this.overpaid = addAdvanceTax(this.overpaid, m.overpaid);
    }
    this.balanceCents += position.advanceCents;
    this.balance = addAdvanceTax(this.balance, position);
    return this;
  }

  view(): FiscalAdvanceTaxes {
    const tax = (t: AdvanceTax) => ({ cbs: centsToMoney(t.cbsCents), ibs: centsToMoney(t.ibsCents) });
    return {
      advanced: { base: centsToMoney(this.advancedCents), ...tax(this.advanced) },
      supplied: { base: centsToMoney(this.suppliedCents), ...tax(this.supplied) },
      offset: { base: centsToMoney(this.offsetCents), ...tax(this.offset) },
      cancelled: { base: centsToMoney(this.cancelledCents), ...tax(this.cancelled) },
      overpaid: tax(this.overpaid),
      debit: tax(
        advanceTaxDebit({
          supplied: this.supplied,
          advanced: this.advanced,
          offset: this.offset,
          cancelled: this.cancelled,
        }),
      ),
      balance: { base: centsToMoney(this.balanceCents), ...tax(this.balance) },
      withoutRule: centsToMoney(this.withoutRuleCents),
    };
  }
}

/**
 * CBS e IBS do pagamento antecipado (ADR-0055 §3). A conta é a de `advanceTaxMovements` (@sl/contracts), venda a venda,
 * sobre os fatos da visão `sale_customer_events`. Nada é gravado: o valor do mês só será congelado na apuração (etapa 8).
 */
@Injectable()
export class FiscalAdvanceTaxesService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly cursors: CursorCodec,
  ) {}

  async summary(auth: RequestAuth, query: FiscalAdvanceTaxQuery): Promise<FiscalAdvanceTaxSummary> {
    const units = this.units(auth, query.unitId);
    const { from, until } = advancePeriod(query.month, units, this.clock.now());
    const entities = new Map(
      units.map((u) => [u.legalEntityId, { id: u.legalEntityId, cnpj: u.legalEntityCnpj, name: u.legalEntityName }]),
    );
    return this.db.run(async (tx) => {
      // As vendas com movimento no mês ou com saldo antes dele; a já encerrada não muda nada.
      const rows = await tx.$queryRaw<EventRow[]>`
        WITH d AS (
          SELECT v.sale_id, v.legal_entity_id, v.occurred_on, v.tax_on, sum(v.received - v.returned) AS net_received,
                 sum(v.recognized) AS recognized
            FROM sale_customer_events v
           WHERE v.legal_entity_id = ANY(${[...entities.keys()]}::uuid[]) AND v.occurred_on <= ${until}::date
           GROUP BY 1, 2, 3, 4)
        SELECT d.sale_id, d.legal_entity_id, d.occurred_on::text, d.tax_on::text,
               (d.net_received * 100)::bigint AS net_cents, (d.recognized * 100)::bigint AS recognized_cents
          FROM d
         WHERE d.sale_id IN (SELECT x.sale_id FROM d x GROUP BY x.sale_id
                             HAVING max(x.occurred_on) >= ${from}::date OR sum(x.net_received - x.recognized) > 0)`;
      const taxOf = await this.rules(tx, [...entities.keys()]);
      const totals = new Map([...entities.keys()].map((id) => [id, new MonthTotals()]));
      for (const [, events] of bySale(rows)) {
        const entity = events[0]!.legal_entity_id;
        totals.get(entity)!.add(daysOf(events), taxOf.get(entity)!, from);
      }
      return {
        month: query.month,
        until,
        testYear: isFiscalTestYear(query.month),
        entities: [...entities.values()]
          .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.cnpj.localeCompare(b.cnpj))
          .map((legalEntity) => ({ legalEntity, ...totals.get(legalEntity.id)!.view() })),
      };
    });
  }

  async sales(auth: RequestAuth, query: FiscalAdvanceTaxSaleQueryParsed): Promise<FiscalAdvanceTaxSalePage> {
    const units = this.units(auth, query.unitId);
    const { from, until } = advancePeriod(query.month, units, this.clock.now());
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('fiscal_advance_taxes', owner, query.cursor) : null;
    if (after && !/^\d{1,15}$/.test(after.name)) throw invalidCursor();
    const entities = [...new Set(units.map((u) => u.legalEntityId))];
    return this.db.run(async (tx) => {
      const picked = await tx.$queryRaw<
        { id: string; number: bigint; legal_entity_id: string; unit_id: string; unit_name: string }[]
      >`
        WITH m AS MATERIALIZED (
          SELECT DISTINCT v.sale_id FROM sale_customer_events v
           WHERE v.legal_entity_id = ANY(${entities}::uuid[])
             AND v.occurred_on BETWEEN ${from}::date AND ${until}::date)
        SELECT s.id, s.number, s.legal_entity_id, u.id AS unit_id, u.name AS unit_name
          FROM m JOIN sales s ON s.id = m.sale_id JOIN units u ON u.id = s.unit_id
         WHERE (${after?.name ?? null}::bigint IS NULL
                OR (s.number, s.id) < (${after?.name ?? null}::bigint, ${after?.id ?? null}::uuid))
         ORDER BY s.number DESC, s.id DESC
         LIMIT ${query.limit + 1}`;
      const page = pageFrom(picked, query.limit, (last) =>
        this.cursors.encodeName('fiscal_advance_taxes', owner, { name: String(last.number), id: last.id }),
      );
      const rows = await tx.$queryRaw<EventRow[]>`
        SELECT v.sale_id, v.legal_entity_id, v.occurred_on::text, v.tax_on::text,
               (sum(v.received - v.returned) * 100)::bigint AS net_cents,
               (sum(v.recognized) * 100)::bigint AS recognized_cents
          FROM sale_customer_events v
         WHERE v.sale_id = ANY(${page.items.map((s) => s.id)}::uuid[]) AND v.occurred_on <= ${until}::date
         GROUP BY v.sale_id, v.legal_entity_id, v.occurred_on, v.tax_on`;
      const taxOf = await this.rules(tx, entities);
      const events = bySale(rows);
      return {
        items: page.items.map((s) => ({
          sale: { id: s.id, number: Number(s.number) },
          unit: { id: s.unit_id, name: s.unit_name },
          ...new MonthTotals().add(daysOf(events.get(s.id) ?? []), taxOf.get(s.legal_entity_id)!, from).view(),
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  /** As unidades dos CNPJs que a pessoa acompanha; com a unidade, só as do CNPJ dela. */
  private units(auth: RequestAuth, unitId: string | undefined): AccessibleUnit[] {
    const readable = auth.units.filter((u) => hasAt(auth.grants, u.id, 'fiscal.read'));
    if (unitId === undefined) return readable;
    const unit = readable.find((u) => u.id === unitId);
    if (!unit) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você pode ver notas' }],
      });
    }
    return readable.filter((u) => u.legalEntityId === unit.legalEntityId);
  }

  /** O imposto de um valor no dia, por CNPJ: a mesma conta da nota, com a regra vigente. Sem regra, nulo. */
  private async rules(tx: TenantTransactionClient, entities: readonly string[]): Promise<Map<string, TaxOf>> {
    const settings = await tx.fiscalSettings.findMany({
      where: { legalEntityId: { in: [...entities] } },
      select: { legalEntityId: true, municipalityCode: true, ibsCbsClassCode: true, issRate: true },
    });
    const out = new Map<string, TaxOf>(entities.map((id) => [id, () => null]));
    for (const s of settings) {
      const book = await taxRuleBook(tx, s.municipalityCode, s.ibsCbsClassCode);
      out.set(s.legalEntityId, (amountCents, on) => {
        const { ibsCbs } = noteTaxes({
          competence: on,
          amountCents,
          issRate: s.issRate.toFixed(2),
          issWithheld: false,
          rules: book(on),
          approximate: null,
        });
        return (
          ibsCbs && {
            cbsCents: moneyToCents(ibsCbs.cbs.amount),
            ibsCents: moneyToCents(ibsCbs.ibsState.amount) + moneyToCents(ibsCbs.ibsMunicipal.amount),
          }
        );
      });
    }
    return out;
  }
}

function bySale(rows: readonly EventRow[]): Map<string, EventRow[]> {
  const out = new Map<string, EventRow[]>();
  for (const r of rows) {
    const list = out.get(r.sale_id);
    if (list) list.push(r);
    else out.set(r.sale_id, [r]);
  }
  return out;
}

function daysOf(rows: readonly EventRow[]): AdvanceTaxDay[] {
  const days = new Map<string, { netReceivedCents: bigint; revenue: { taxOn: string; cents: bigint }[] }>();
  for (const r of rows) {
    const on = r.occurred_on;
    const day = days.get(on) ?? { netReceivedCents: 0n, revenue: [] };
    day.netReceivedCents += r.net_cents;
    if (r.recognized_cents !== 0n) day.revenue.push({ taxOn: r.tax_on ?? on, cents: r.recognized_cents });
    days.set(on, day);
  }
  return [...days].map(([on, day]) => ({ on, ...day }));
}
