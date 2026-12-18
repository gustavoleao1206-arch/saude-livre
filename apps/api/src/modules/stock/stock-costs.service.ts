import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  moneyToCents,
  type StockCostInformInput,
  type StockCostList,
  type StockCostListQuery,
  type StockCostPosition,
  type StockUncostedLot,
  ticksToUnitPrice,
  unitPriceToTicks,
} from '@sl/contracts';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { informStockCost } from './stock-ledger.js';
import { requireUnit } from './stock-reads.service.js';
import { LOT_SELECT, toLotRef, unitOf } from './stock-views.js';

const COSTS = 'stock.costs.read';

/**
 * (ADR-0053) O custo médio por apresentação e CNPJ, nas unidades em que a pessoa vê custos, e o custo informado depois
 * para as doses que entraram sem custo. Quem calcula e grava é o banco (`stock_post` e `stock_cost_inform`).
 */
@Injectable()
export class StockCostsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  async list(auth: RequestAuth, query: StockCostListQuery): Promise<StockCostList> {
    const units = query.unitId
      ? [requireUnit(auth, query.unitId, COSTS, 'ver os custos do estoque')]
      : auth.units.filter((u) => hasAt(auth.grants, u.id, COSTS));
    return this.db.run((tx) => this.read(tx, auth, units));
  }

  private async read(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    units: readonly AccessibleUnit[],
    only?: { legalEntityId: string; productId: string },
  ): Promise<StockCostList> {
    const entityIds = [...new Set(units.map((u) => u.legalEntityId))];
    const nameOf = new Map(units.map((u) => [u.id, u.name]));
    const positions = await tx.stockCostPosition.findMany({
      where: {
        legalEntityId: { in: only ? [only.legalEntityId] : entityIds },
        ...(only ? { productId: only.productId } : {}),
      },
    });
    const balances = await tx.stockBalance.findMany({
      where: {
        unitId: { in: units.map((u) => u.id) },
        onHand: { gt: 0 },
        ...(only ? { lot: { productId: only.productId } } : {}),
      },
      select: { unitId: true, onHand: true, uncosted: true, lot: { select: LOT_SELECT } },
    });
    const positionOf = new Map(positions.map((p) => [`${p.legalEntityId}:${p.productId}`, p]));
    const groups = new Map<
      string,
      { entity: AccessibleUnit; lot: (typeof balances)[number]['lot']; rows: typeof balances }
    >();
    for (const b of balances) {
      const unit = unitOf(auth, b.unitId)!;
      const key = `${unit.legalEntityId}:${b.lot.product.id}`;
      const g = groups.get(key) ?? { entity: unit, lot: b.lot, rows: [] };
      g.rows.push(b);
      groups.set(key, g);
    }

    let totalCents = 0n;
    const items: StockCostPosition[] = [];
    for (const [key, g] of groups) {
      const position = positionOf.get(key);
      // Saldo sem posição só existe antes do primeiro lançamento da rede: nada tem custo ainda.
      if (!position) continue;
      const perUnit = new Map<string, { costed: number; uncosted: number }>();
      for (const b of g.rows) {
        const u = perUnit.get(b.unitId) ?? { costed: 0, uncosted: 0 };
        u.costed += b.onHand - b.uncosted;
        u.uncosted += b.uncosted;
        perUnit.set(b.unitId, u);
      }
      const costedDoses = [...perUnit.values()].reduce((s, u) => s + u.costed, 0);
      const averageTicks = position.doses > 0 ? unitPriceToTicks(position.value.div(position.doses).toFixed(4)) : null;
      // Com todas as doses do CNPJ na consulta, o valor é o da posição, sem arredondar a média antes.
      const cents =
        costedDoses === position.doses
          ? moneyToCents(position.value.toFixed(2))
          : ((averageTicks ?? 0n) * BigInt(costedDoses) + 50n) / 100n;
      totalCents += cents;
      items.push({
        legalEntity: {
          id: g.entity.legalEntityId,
          name: g.entity.legalEntityName,
          cnpj: g.entity.legalEntityCnpj,
        },
        product: {
          id: g.lot.product.id,
          tradeName: g.lot.product.tradeName,
          manufacturer: g.lot.product.manufacturer,
          vaccineId: g.lot.product.vaccine.id,
          vaccineName: g.lot.product.vaccine.name,
        },
        averageCost: averageTicks === null ? null : ticksToUnitPrice(averageTicks),
        costedDoses,
        value: centsToMoney(cents),
        uncostedDoses: [...perUnit.values()].reduce((s, u) => s + u.uncosted, 0),
        units: [...perUnit.entries()]
          .map(([unitId, u]) => ({
            unitId,
            unitName: nameOf.get(unitId) ?? '',
            costedDoses: u.costed,
            uncostedDoses: u.uncosted,
          }))
          .sort((a, b) => a.unitName.localeCompare(b.unitName, 'pt-BR')),
        updatedAt: position.updatedAt.toISOString(),
      });
    }
    items.sort(
      (a, b) =>
        a.product.vaccineName.localeCompare(b.product.vaccineName, 'pt-BR') ||
        a.product.tradeName.localeCompare(b.product.tradeName, 'pt-BR') ||
        a.legalEntity.name.localeCompare(b.legalEntity.name, 'pt-BR'),
    );
    const uncostedLots: StockUncostedLot[] = balances
      .filter((b) => b.uncosted > 0)
      .map((b) => ({
        unitId: b.unitId,
        unitName: nameOf.get(b.unitId) ?? '',
        lot: toLotRef(b.lot),
        doses: b.uncosted,
        canInform: hasAt(auth.grants, b.unitId, 'stock.adjust'),
      }))
      .sort(
        (a, b) =>
          a.lot.product.vaccineName.localeCompare(b.lot.product.vaccineName, 'pt-BR') ||
          a.lot.lotNumber.localeCompare(b.lot.lotNumber) ||
          a.unitName.localeCompare(b.unitName, 'pt-BR'),
      );
    return {
      items,
      uncostedLots,
      totals: {
        costedDoses: items.reduce((s, i) => s + i.costedDoses, 0),
        value: centsToMoney(totalCents),
        uncostedDoses: items.reduce((s, i) => s + i.uncostedDoses, 0),
      },
    };
  }

  /** Informa o custo das doses sem custo de um lote e devolve a posição da apresentação naquela unidade. */
  async inform(auth: RequestAuth, client: ClientInfo, input: StockCostInformInput): Promise<StockCostPosition> {
    const unit = requireUnit(auth, input.unitId, 'stock.adjust', 'informar o custo do estoque');
    requireUnit(auth, input.unitId, COSTS, 'ver os custos do estoque');
    return this.db.run(async (tx) => {
      const average = async (productId: string) => {
        const p = await tx.stockCostPosition.findUnique({
          where: {
            tenantId_legalEntityId_productId: {
              tenantId: auth.session.tenantId,
              legalEntityId: unit.legalEntityId,
              productId,
            },
          },
        });
        return p && p.doses > 0 ? p.value.div(p.doses).toFixed(4) : null;
      };
      const lot = await tx.stockLot.findUnique({ where: { id: input.lotId }, select: LOT_SELECT });
      const before = lot ? await average(lot.product.id) : null;
      // O lote de outra rede não aparece aqui nem no banco: `resource.not_found`.
      await informStockCost(tx, { ...input, recordedBy: auth.user.id });
      const productId = lot!.product.id;
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'stock.cost_informed',
          unitId: unit.id,
          unitName: unit.name,
          entityType: 'stock_lot',
          entityId: input.lotId,
          entityLabel: `Lote ${lot!.lotNumber}`,
          changes: {
            lotId: input.lotId,
            productId,
            doses: input.doses,
            unitCost: ticksToUnitPrice(unitPriceToTicks(input.unitCost)),
            averageBefore: before,
            averageAfter: await average(productId),
          },
        },
        tx,
      );
      const after = await this.read(tx, auth, [unit], { legalEntityId: unit.legalEntityId, productId });
      return after.items[0]!;
    });
  }
}
