// API fictícia do CUSTO MÉDIO (ADR-0053; 0.67.0), em memória, com as regras de leitura e de recusa da API real
// (`apps/api/src/modules/stock/stock-costs.service.ts`).
// Diferenças assumidas: a média sai do físico de agora pelo custo de cada lote (a API guarda a posição e move a média a
// cada lançamento), e as outras telas fictícias seguem com o custo do lote. O custo informado vale para o lote inteiro.
import * as C from "@sl/contracts";
import type { StockData } from "@/features/stock/data";
import { mockLotCosts } from "./stock-lot-cost";
import { balances, hasAt, type StockState } from "./stock-state";
import { authorize, fail, now, parse } from "./store";

export function createStockCostsMock(
  session: C.SessionContext,
  db: StockState,
): Pick<StockData, "costs" | "informCost"> {
  function read(units: C.SessionContext["units"]): C.StockCostList {
    const costs = mockLotCosts(db);
    const unitOf = new Map(units.map((u) => [u.id, u]));
    const rows = units.flatMap((u) => balances(db, session, u.id)).filter((b) => b.onHand > 0);
    const groups = new Map<string, typeof rows>();
    for (const b of rows) {
      const key = `${unitOf.get(b.unitId)!.legalEntityId}:${b.lot.product.id}`;
      groups.set(key, [...(groups.get(key) ?? []), b]);
    }
    let total = 0n;
    const items = [...groups.values()].map((list): C.StockCostPosition => {
      const entity = unitOf.get(list[0]!.unitId)!;
      const { product } = list[0]!.lot;
      const ticks = list.reduce((s, b) => s + (costs.get(b.lot.id) ?? 0n) * BigInt(b.onHand), 0n);
      const costedOf = (b: (typeof rows)[number]) => (costs.has(b.lot.id) ? b.onHand : 0);
      const costedDoses = list.reduce((s, b) => s + costedOf(b), 0);
      const cents = (ticks + 50n) / 100n;
      total += cents;
      return {
        legalEntity: { id: entity.legalEntityId, name: entity.legalEntityName, cnpj: entity.legalEntityCnpj },
        product: {
          id: product.id,
          tradeName: product.tradeName,
          manufacturer: product.manufacturer,
          vaccineId: product.vaccineId,
          vaccineName: product.vaccineName,
        },
        averageCost: costedDoses ? C.ticksToUnitPrice((ticks + BigInt(costedDoses) / 2n) / BigInt(costedDoses)) : null,
        costedDoses,
        value: C.centsToMoney(cents),
        uncostedDoses: list.reduce((s, b) => s + b.onHand - costedOf(b), 0),
        units: [...new Set(list.map((b) => b.unitId))].map((unitId) => {
          const mine = list.filter((b) => b.unitId === unitId);
          return {
            unitId,
            unitName: unitOf.get(unitId)!.name,
            costedDoses: mine.reduce((s, b) => s + costedOf(b), 0),
            uncostedDoses: mine.reduce((s, b) => s + b.onHand - costedOf(b), 0),
          };
        }),
        updatedAt: new Date(now()).toISOString(),
      };
    });
    items.sort((a, b) => a.product.vaccineName.localeCompare(b.product.vaccineName, "pt-BR"));
    return C.StockCostListSchema.parse({
      items,
      uncostedLots: rows
        .filter((b) => !costs.has(b.lot.id))
        .map((b) => ({
          unitId: b.unitId,
          unitName: unitOf.get(b.unitId)!.name,
          lot: b.lot,
          doses: b.onHand,
          canInform: hasAt(session, b.unitId, "stock.adjust"),
        }))
        .sort((a, b) => a.lot.product.vaccineName.localeCompare(b.lot.product.vaccineName, "pt-BR")),
      totals: {
        costedDoses: items.reduce((s, i) => s + i.costedDoses, 0),
        value: C.centsToMoney(total),
        uncostedDoses: items.reduce((s, i) => s + i.uncostedDoses, 0),
      },
    });
  }
  return {
    async costs(input) {
      await authorize(session, "stock.costs.read");
      const { unitId } = parse(C.StockCostListQuerySchema, input);
      if (unitId && !hasAt(session, unitId, "stock.costs.read")) fail("validation_failed", "unitId");
      return read(
        session.units.filter((u) => (unitId ? u.id === unitId : true) && hasAt(session, u.id, "stock.costs.read")),
      );
    },
    async informCost(input) {
      await authorize(session, "stock.adjust");
      const data = parse(C.StockCostInformRequestSchema, input);
      if (!hasAt(session, data.unitId, "stock.adjust") || !hasAt(session, data.unitId, "stock.costs.read"))
        fail("validation_failed", "unitId");
      const row = balances(db, session, data.unitId).find((b) => b.lot.id === data.lotId);
      if (!row) fail("resource.not_found");
      if (mockLotCosts(db).has(data.lotId)) fail("stock.cost_not_pending");
      if (row!.onHand !== data.doses) fail("stock.cost_changed");
      db.informedCosts[data.lotId] = data.unitCost;
      return read(session.units.filter((u) => u.id === data.unitId)).items.find(
        (i) => i.product.id === row!.lot.product.id,
      )!;
    },
  };
}
