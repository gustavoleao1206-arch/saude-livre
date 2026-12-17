import type { PackageOfferBook } from '@sl/contracts';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { currentPrices, priceKey } from '../sales/sales-config.service.js';
import { saleDay, saleFreeDoses } from '../sales/sale-availability.js';
import { discountLimitAt } from '../sales/sale-pricing.js';

/** Uma leitura por unidade, independente da quantidade de pacotes no catálogo. Sem custos na consulta da recepção. */
export async function packageOffers(
  tx: TenantTransactionClient,
  auth: RequestAuth,
  unitId: string,
  now: Date,
): Promise<PackageOfferBook> {
  const unit = auth.units.find((u) => u.id === unitId);
  if (!unit || !hasAt(auth.grants, unitId, 'packages.read')) {
    throw new ProblemException('validation_failed', {
      errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você consulta pacotes' }],
    });
  }
  const seeStock = hasAt(auth.grants, unitId, 'stock.read');
  const managerial = hasAt(auth.grants, unitId, 'stock.costs.read') && hasAt(auth.grants, unitId, 'packages.manage');
  const [prices, vaccines, packages, term, discountLimitPercent, scope, quantities] = await Promise.all([
    currentPrices(tx, unitId, now),
    tx.vaccine.findMany({
      where: { status: 'active', cardGroup: { not: null } },
      select: { id: true, name: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
    tx.vaccinePackage.findMany({ where: { status: 'active' }, select: { id: true } }),
    tx.packageTerm.findFirst({ where: { status: 'published' }, orderBy: { version: 'desc' }, select: { id: true } }),
    discountLimitAt(tx, auth, unitId),
    tx.$queryRaw<{ enabled: boolean }[]>`SELECT intercompany_enabled(${auth.session.tenantId}::uuid) AS enabled`,
    saleFreeDoses(tx, saleDay(unitId, unit.timezone, now)),
  ]);
  const costs = managerial
    ? await tx.$queryRaw<{ id: string; cost: string; at: Date }[]>`
   SELECT DISTINCT ON(p.vaccine_id) p.vaccine_id AS id, i.unit_cost_per_dose::numeric(18,4)::text AS cost, r.received_at AS at
   FROM stock_receipt_items i
   JOIN stock_receipts r ON r.tenant_id=i.tenant_id AND r.id=i.receipt_id
   JOIN vaccine_products p ON p.tenant_id=i.tenant_id AND p.id=i.product_id
   WHERE r.unit_id=${unitId}::uuid AND r.reversed_at IS NULL AND NOT i.is_bonus AND r.received_at <= ${now}
   ORDER BY p.vaccine_id, r.received_at DESC, i.id DESC`
    : [];
  const references = new Map(costs.map((s) => [s.id, s]));
  return {
    unitId,
    asOf: now.toISOString(),
    termId: term?.id ?? null,
    discountLimitPercent,
    intercompany: scope[0]?.enabled ?? false,
    vaccines: vaccines.map((v) => {
      const c = references.get(v.id);
      return {
        ...v,
        available: Math.min(seeStock ? Number.MAX_SAFE_INTEGER : 1, Math.max(0, quantities.get(v.id) ?? 0)),
        price: prices.get(priceKey('vaccine', v.id))?.price ?? null,
        cost: c?.cost ?? null,
        costAt: c?.at.toISOString() ?? null,
      };
    }),
    packages: packages.map(({ id }) => {
      const p = prices.get(priceKey('package', id));
      return { id, price: p?.price ?? null, validFrom: p?.validFrom.toISOString() ?? null, source: p?.source ?? null };
    }),
  };
}
