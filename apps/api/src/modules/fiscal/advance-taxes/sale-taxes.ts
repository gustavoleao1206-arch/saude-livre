import { type AdvanceTax, type AdvanceTaxDay, moneyToCents } from '@sl/contracts';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { noteTaxes, taxRuleBook } from '../fiscal-content.js';

/** A CBS e o IBS das vendas: uma conta só para a antecipação (ADR-0055 §3) e para a apuração do mês (ADR-0057 §2). */

export type TaxOf = (cents: bigint, on: string) => AdvanceTax | null;
export interface SaleEventRow {
  readonly sale_id: string;
  readonly legal_entity_id: string;
  /** Os dias em texto (AAAA-MM-DD) e os valores em centavos: são dezenas de milhares de linhas. */
  readonly occurred_on: string;
  readonly tax_on: string | null;
  readonly net_cents: bigint;
  readonly recognized_cents: bigint;
}

/** O imposto de um valor no dia, por CNPJ: a mesma conta da nota, com a regra vigente. Sem regra, nulo. */
export async function saleTaxRules(
  tx: TenantTransactionClient,
  entities: readonly string[],
): Promise<Map<string, TaxOf>> {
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

export function bySale(rows: readonly SaleEventRow[]): Map<string, SaleEventRow[]> {
  const out = new Map<string, SaleEventRow[]>();
  for (const r of rows) {
    const list = out.get(r.sale_id);
    if (list) list.push(r);
    else out.set(r.sale_id, [r]);
  }
  return out;
}

export function daysOf(rows: readonly SaleEventRow[]): AdvanceTaxDay[] {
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
