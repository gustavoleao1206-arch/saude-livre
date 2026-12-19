import * as C from "@sl/contracts";
import type { StockState } from "./stock-state";

/** Mesma prioridade de custos do servidor nos relatórios, no painel e no assistente. */
export function mockLotCosts(db: StockState) {
  const sums = new Map<string, { ticks: bigint; doses: bigint }>();
  for (const r of db.receipts.filter((r) => !r.reversed))
    for (const item of r.items)
      for (const l of item.lots) {
        const s = sums.get(l.lot.id) ?? { ticks: 0n, doses: 0n };
        s.ticks += BigInt(l.doses) * C.unitPriceToTicks(item.unitCostPerDose);
        s.doses += BigInt(l.doses);
        sums.set(l.lot.id, s);
      }
  const out = new Map<string, bigint>();
  for (const [id, s] of sums) if (s.doses > 0n) out.set(id, (s.ticks + s.doses / 2n) / s.doses);
  // A mesma precedência da API. Sem recebimento, vale o saldo inicial aprovado mais recente com custo.
  const approved = db.requests
    .filter((r) => r.status === "approved" && db.openings[r.id])
    .reverse()
    .sort((a, b) => (b.decided?.at ?? "").localeCompare(a.decided?.at ?? ""));
  const lotIds = new Map(db.lots.map((l) => [`${l.product.id}:${l.lotNumber}`, l.id]));
  for (const r of approved) {
    for (const line of db.openings[r.id]!.lines ?? []) {
      const lotId = lotIds.get(`${line.productId}:${line.lotNumber}`);
      if (lotId && !out.has(lotId) && line.unitCostPerDose) out.set(lotId, C.unitPriceToTicks(line.unitCostPerDose));
    }
  }
  // (ADR-0053) O custo informado depois só vale para o lote que não tinha nenhum.
  for (const [id, cost] of Object.entries(db.informedCosts)) if (!out.has(id)) out.set(id, C.unitPriceToTicks(cost));
  return out;
}
