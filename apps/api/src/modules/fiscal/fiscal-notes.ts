import {
  centsToMoney,
  type FiscalDocumentStatus,
  type FiscalNoteReview,
  type FiscalSaleNotes,
  moneyToCents,
} from '@sl/contracts';
import { type Sql, sql } from '../../core/db/sql.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { Prisma } from '../../generated/prisma/client.js';

/*
 * A nota do pacote por dose (ADR-0055 §4): o que cada nota deveria cobrir hoje. A nota autorizada que não bate mais com
 * a venda nunca é cancelada sozinha; ela aparece para conferir.
 */

/** O que a venda tem hoje para uma nota: o valor e, na nota da dose, a vacina e a aplicação que vale. */
export interface NoteFacts {
  readonly amount: Prisma.Decimal | null;
  readonly entitlementId: string | null;
  readonly vaccine: string | null;
  readonly applicationId: string | null;
  readonly appliedAt: Date | null;
  readonly appliedOn: string | null;
  /** A aplicação que a nota emitida descreve (a de hoje, se a correção não mudou nada do que a nota diz). */
  readonly notedApplicationId: string | null;
}

/**
 * ADR-0068: a nota da dose diz a vacina, o lote e o dia. Corrigido só o resto do registro (o local, a dose do esquema ou a
 * hora do mesmo dia), a aplicação de hoje é a que ela descreve, e não há o que conferir. Estornada e aplicada de novo é outra
 * aplicação, mesmo no mesmo lote. A mesma regra na nota e na tela de vendas.
 */
export const notedDoseStands = (noted: Sql, current: Sql, timezone: Sql): Sql => sql`EXISTS (
  WITH RECURSIVE chain AS (
    SELECT o.id, o.rectifies_id FROM vaccine_applications o WHERE o.id = ${current}
    UNION ALL
    SELECT o.id, o.rectifies_id FROM vaccine_applications o JOIN chain c ON o.id = c.rectifies_id)
  SELECT 1 FROM chain c
    JOIN vaccine_applications w ON w.id = c.id
    JOIN vaccine_applications v ON v.id = ${current}
   WHERE c.id = ${noted} AND w.product_id = v.product_id AND w.lot_id = v.lot_id
     AND (w.applied_at AT TIME ZONE ${timezone})::date = (v.applied_at AT TIME ZONE ${timezone})::date)`;

export async function noteFacts(tx: TenantTransactionClient, ids: readonly string[]): Promise<Map<string, NoteFacts>> {
  if (ids.length === 0) return new Map();
  const rows = await tx.$queryRaw<
    {
      id: string;
      amount: Prisma.Decimal | null;
      entitlement_id: string | null;
      vaccine: string | null;
      application_id: string | null;
      applied_at: Date | null;
      applied_on: string | null;
      noted: string | null;
    }[]
  >`
    WITH d AS MATERIALIZED (
      SELECT f.id, f.tenant_id, f.sale_id, f.entitlement_id, f.snapshot_id, u.timezone
        FROM fiscal_documents f JOIN units u ON u.id = f.unit_id WHERE f.id = ANY(${ids}::uuid[])
    ), shares AS MATERIALIZED (
      SELECT x.entitlement_id, x.amount
        FROM (SELECT DISTINCT tenant_id, sale_id FROM d WHERE entitlement_id IS NOT NULL) s
       CROSS JOIN LATERAL sale_dose_amounts(s.tenant_id, s.sale_id) x
    )
    SELECT d.id, d.entitlement_id, v.name AS vaccine, a.id AS application_id, a.applied_at,
           (a.applied_at AT TIME ZONE d.timezone)::date::text AS applied_on,
           CASE WHEN d.entitlement_id IS NULL THEN sale_note_amount(d.tenant_id, d.sale_id) ELSE x.amount END AS amount,
           CASE WHEN ${notedDoseStands(sql`n.id`, sql`a.id`, sql`d.timezone`)} THEN a.id ELSE n.id END AS noted
      FROM d
      LEFT JOIN dose_entitlements e ON e.id = d.entitlement_id
      LEFT JOIN vaccines v ON v.id = e.vaccine_id
      LEFT JOIN vaccine_applications a ON a.entitlement_id = d.entitlement_id AND a.reversed_at IS NULL
      LEFT JOIN shares x ON x.entitlement_id = d.entitlement_id
      LEFT JOIN LATERAL (
        SELECT i.application_id AS id FROM fiscal_document_snapshot_items i
         WHERE d.entitlement_id IS NOT NULL AND i.snapshot_id = d.snapshot_id LIMIT 1) n ON true`;
  return new Map(
    rows.map((r) => [
      r.id,
      {
        amount: r.amount,
        entitlementId: r.entitlement_id,
        vaccine: r.vaccine,
        applicationId: r.application_id,
        appliedAt: r.applied_at,
        appliedOn: r.applied_on,
        notedApplicationId: r.noted,
      },
    ]),
  );
}

/** O que conferir na nota autorizada; as outras situações já dizem o que fazer. */
export function reviewOf(
  doc: { status: string; amount: string },
  facts: NoteFacts | undefined,
): FiscalNoteReview | null {
  if (doc.status !== 'authorized' || !facts) return null;
  if (facts.entitlementId) {
    if (!facts.applicationId) return 'dose_reversed';
    if (facts.notedApplicationId && facts.notedApplicationId !== facts.applicationId) return 'application_changed';
  }
  return facts.amount !== null && facts.amount.toFixed(2) !== doc.amount ? 'amount_changed' : null;
}

/** As notas que a venda deveria ter e as que tem. A venda já foi conferida (rede, unidade e permissão). */
export async function saleNotes(
  tx: TenantTransactionClient,
  sale: {
    readonly id: string;
    readonly tenantId: string;
    readonly number: number | null;
    readonly packageNoteTiming: string | null;
    readonly timezone: string;
    /** Confirmada, com total e quitada. */
    readonly settled: boolean;
  },
): Promise<FiscalSaleNotes> {
  const documents = await tx.fiscalDocument.findMany({
    where: { saleId: sale.id, status: { not: 'cancelled' } },
    select: { id: true, status: true, number: true, amount: true, entitlementId: true },
  });
  const facts = await noteFacts(
    tx,
    documents.map((d) => d.id),
  );
  const view = (d: (typeof documents)[number] | undefined) => ({
    document: d ? { id: d.id, status: d.status as FiscalDocumentStatus, number: d.number } : null,
    review: d ? reviewOf({ status: d.status, amount: d.amount.toFixed(2) }, facts.get(d.id)) : null,
  });
  const [total] = await tx.$queryRaw<{ amount: Prisma.Decimal }[]>`
    SELECT sale_note_amount(${sale.tenantId}::uuid, ${sale.id}::uuid) AS amount`;
  const noteAmount = total?.amount.toFixed(2) ?? '0.00';
  const saleDocument = documents.find((d) => d.entitlementId === null);
  const byDose = sale.packageNoteTiming === 'application';
  const rows = byDose
    ? await tx.$queryRaw<
        { id: string; vaccine: string; amount: Prisma.Decimal | null; applied_on: string | null; status: string }[]
      >`
        SELECT e.id, v.name AS vaccine, x.amount, e.status,
               (a.applied_at AT TIME ZONE ${sale.timezone})::date::text AS applied_on
          FROM dose_entitlements e
          JOIN vaccines v ON v.id = e.vaccine_id
          LEFT JOIN sale_dose_amounts(${sale.tenantId}::uuid, ${sale.id}::uuid) x ON x.entitlement_id = e.id
          LEFT JOIN vaccine_applications a ON a.entitlement_id = e.id AND a.reversed_at IS NULL
         WHERE e.sale_id = ${sale.id}::uuid AND e.package_item_position IS NOT NULL
         ORDER BY a.applied_at NULLS LAST, e.package_item_position, e.dose_index, e.id`
    : [];
  const ofDose = new Map(documents.map((d) => [d.entitlementId, d]));
  const doses = rows
    .filter((r) => r.applied_on !== null || ofDose.has(r.id))
    .map((r) => {
      const amount = r.amount?.toFixed(2) ?? '0.00';
      return {
        entitlementId: r.id,
        vaccine: r.vaccine,
        appliedOn: r.applied_on,
        amount,
        ...view(ofDose.get(r.id)),
        missing: sale.settled && r.applied_on !== null && moneyToCents(amount) > 0n && !ofDose.has(r.id),
      };
    });
  return {
    sale: { id: sale.id, number: sale.number },
    timing: sale.packageNoteTiming as FiscalSaleNotes['timing'],
    note:
      moneyToCents(noteAmount) > 0n || saleDocument
        ? {
            amount: centsToMoney(moneyToCents(noteAmount)),
            ...view(saleDocument),
            missing: sale.settled && moneyToCents(noteAmount) > 0n && !saleDocument,
          }
        : null,
    doses,
    waitingDoses: rows.filter((r) => r.applied_on === null && r.status !== 'cancelled').length,
  };
}
