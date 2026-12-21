import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createStockMock } from "@/mocks/supplies/stock";
import { getStockState, post, balance } from "@/mocks/supplies/stock-state";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { getMockSession } from "@/mocks/session";
import { admin, manager, unitId, key, receipt, approvedOrder } from "./fixtures";
let api: ReturnType<typeof createStockMock>;
beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
  api = createStockMock(admin());
});
function invariant() {
  const db = getStockState(admin());
  for (const u of admin().units)
    for (const l of db.lots) {
      const movements = db.movements.filter((m) => m.unitId === u.id && m.lot.id === l.id);
      const b = balance(db, admin(), u.id, l);
      expect(b.onHand).toBe(movements.reduce((n, m) => n + m.onHandDelta, 0));
      expect(b.reserved).toBe(movements.reduce((n, m) => n + m.reservedDelta, 0));
      expect(b.blocked).toBe(movements.reduce((n, m) => n + m.blockedDelta, 0));
      expect(b.blocked).toBe(
        db.blocks.filter((v) => v.unitId === u.id && v.lot.id === l.id).reduce((n, v) => n + v.dosesRemaining, 0),
      );
      expect(b.onHand).toBeGreaterThanOrEqual(b.reserved + b.blocked);
      for (const m of movements) {
        if (m.blockedDelta !== 0) expect(db.blocks.some((v) => v.id === m.blockId)).toBe(true);
        const signs = C.STOCK_MOVEMENT_SIGNS[m.kind];
        for (const k of ["onHand", "reserved", "blocked"] as const) {
          const n = m[`${k}Delta`],
            sign = signs[k];
          expect(
            sign === "+" ? n > 0 : sign === "-" ? n < 0 : sign === "0" ? n === 0 : sign === "+0" ? n >= 0 : n <= 0,
          ).toBe(true);
        }
      }
    }
}
afterEach(invariant);
const firstLot = () => getStockState(admin()).lots[0]!;
describe("recebimentos e livro-razão", () => {
  it("semeia situações FEFO, vencido, bloqueios, recebimentos, inventário e equipamentos", async () => {
    const p = await api.balances({ unitId });
    expect(p.items.map((b) => b.daysToExpiry)).toEqual([-1, 20, 45, 80, 150, 180, 200, 240, 240]);
    expect((await api.receipts({ unitId })).items.some((r) => r.withoutOrder)).toBe(true);
    expect((await api.receipts({ unitId })).items.some((r) => !r.withoutOrder)).toBe(true);
    expect((await api.inventories({})).items).toHaveLength(1);
  });
  it("recebe dois lotes, trava apresentação, calcula custos e integra pedido", async () => {
    const input = receipt(),
      order = approvedOrder();
    input.items[0]!.orderItemId = order.items[0]!.id;
    const r = await api.createReceipt(input);
    expect(r.items[0]).toMatchObject({
      doses: 20,
      acquisitionCost: "300.00",
      unitCostPerDose: "15.0000",
      priceVariancePercent: 0,
    });
    expect(order.status).toBe("partially_received");
    invariant();
    input.invoice.number++;
    input.invoice.accessKey = key(input.invoice.number);
    input.items[0]!.quantity = 8;
    input.items[0]!.lots = [
      { lotNumber: "TESTE-C", expiresOn: "2027-06-30", manufacturedOn: null, doses: 80, holdReason: null },
    ];
    input.items[0]!.costs.product = "1200.00";
    input.invoice.total = "1200.00";
    await api.createReceipt(input);
    expect(order.status).toBe("received");
    expect(getSuppliesStore(admin()).products[0]!.locked).toBe(true);
  });
  it.each([
    [
      "chave",
      (r: C.StockReceiptCreateRequestParsed) => {
        r.invoice.accessKey = "0".repeat(44);
      },
      "validation_failed",
      "invoice.accessKey",
    ],
    [
      "série",
      (r: C.StockReceiptCreateRequestParsed) => {
        r.invoice.series = 4;
      },
      "validation_failed",
      "invoice.series",
    ],
    [
      "número",
      (r: C.StockReceiptCreateRequestParsed) => {
        r.invoice.number = 9;
      },
      "validation_failed",
      "invoice.number",
    ],
    [
      "destinatário",
      (r: C.StockReceiptCreateRequestParsed) => {
        r.invoice.recipientCnpj = "11444777000161";
      },
      "stock.receipt_recipient_mismatch",
      "invoice.recipientCnpj",
    ],
    [
      "emitente",
      (r: C.StockReceiptCreateRequestParsed) => {
        r.supplierId = supplyId(203);
      },
      "stock.receipt_issuer_mismatch",
      "invoice.issuerCnpj",
    ],
    [
      "total",
      (r: C.StockReceiptCreateRequestParsed) => {
        r.invoice.total = "301.00";
      },
      "stock.invoice_total_mismatch",
      "invoice.total",
    ],
    [
      "conversão",
      (r: C.StockReceiptCreateRequestParsed) => {
        r.items[0]!.quantity = 3;
      },
      "stock.conversion_invalid",
      "items.0.lots.0.doses",
    ],
    [
      "curta",
      (r: C.StockReceiptCreateRequestParsed) => {
        r.items[0]!.lots[0]!.expiresOn = "2026-11-20";
      },
      "stock.short_expiry_unconfirmed",
      "items.0.confirmShortExpiry",
    ],
    [
      "vencida",
      (r: C.StockReceiptCreateRequestParsed) => {
        r.items[0]!.lots[0]!.expiresOn = "2026-11-12";
      },
      "validation_failed",
      "items.0.lots.0.expiresOn",
    ],
    [
      "sem pedido",
      (r: C.StockReceiptCreateRequestParsed) => {
        r.withoutOrderReason = null;
      },
      "validation_failed",
      "withoutOrderReason",
    ],
  ])("recusa %s no campo certo e desfaz todas as linhas", async (_name, change, code, path) => {
    const input = receipt(),
      before = structuredClone(getStockState(admin()));
    change(input);
    await expect(api.createReceipt(input)).rejects.toMatchObject({
      code,
      problem:
        code === "stock.invoice_total_mismatch"
          ? { detail: "A soma dos itens é R$ 300.00." }
          : { errors: expect.arrayContaining([expect.objectContaining({ path })]) },
    });
    expect(getStockState(admin())).toEqual(before);
  });
  it("chave duplicada traz existingId e conflito de validade aponta lote", async () => {
    const r = await api.createReceipt(receipt());
    await expect(api.createReceipt(receipt())).rejects.toMatchObject({
      code: "stock.receipt_duplicate",
      problem: { existingId: r.id },
    });
    const v = receipt(1235);
    v.items[0]!.lots[0]!.expiresOn = "2027-07-01";
    await expect(api.createReceipt(v)).rejects.toMatchObject({ code: "stock.lot_mismatch" });
  });
  it("normaliza lotes e aceita validade curta confirmada", async () => {
    const v = receipt();
    v.items[0]!.confirmShortExpiry = true;
    v.items[0]!.lots[0]!.lotNumber = "cur to";
    v.items[0]!.lots[0]!.expiresOn = "2026-11-20";
    const r = await api.createReceipt(v);
    expect(r.items[0]!.lots[0]!.lot.lotNumber).toBe("CURTO");
  });
  it.each(["arrival_temperature", "recall"] as const)("entrada com origem %s já nasce bloqueada", async (origin) => {
    const v = receipt();
    if (origin === "arrival_temperature") v.arrivalTemperatureC = 9;
    if (origin === "recall")
      await api.createRecall({ vaccineId: supplyId(1), lotNumber: "TESTE-A", reason: "Alerta sintético" });
    const r = await api.createReceipt(v);
    expect(r.quarantine).toBe(false);
    expect(r.items[0]!.lots[0]!.blockedDoses).toBe(10);
    expect(getStockState(admin()).blocks.some((b) => b.receiptId === r.id && b.origin === origin)).toBe(true);
  });
  it("tolera cinco centavos; recusa total divergente só sem recusas", async () => {
    const v = receipt();
    v.invoice.total = "300.05";
    await api.createReceipt(v);
    invariant();
    const w = receipt(1235);
    w.invoice.total = "999.00";
    w.refusals = [{ productId: supplyId(101), commercialUnit: "dose", quantity: 1, reason: "damaged", note: null }];
    await api.createReceipt(w);
  });
  it("a bonificação com valor na nota conta no total dela e entra com custo zero, como na API", async () => {
    const v = receipt();
    v.items[0]!.isBonus = true;
    const r = await api.createReceipt(v);
    expect(r.items[0]).toMatchObject({ isBonus: true, acquisitionCost: "0.00", unitCostPerDose: "0.0000" });
  });
  it("bonificação custa zero, não usa pedido e exige justificativa (decisão 16)", async () => {
    const v = receipt();
    v.items[0]!.isBonus = true;
    v.items[0]!.costs.product = "0";
    v.invoice.total = "0";
    v.withoutOrderReason = null;
    await expect(api.createReceipt(v)).rejects.toMatchObject({
      problem: { code: "validation_failed", errors: [{ path: "withoutOrderReason" }] },
    });
    v.withoutOrderReason = "Doação do fabricante para a campanha";
    const r = await api.createReceipt(v);
    expect(r.items[0]!.unitCostPerDose).toBe("0.0000");
    expect(r.withoutOrder).toBe(false);
  });
  it("custos incluem os sete componentes e variação >5% alerta sem bloquear", async () => {
    const v = receipt();
    v.items[0]!.costs = {
      product: "300.00",
      discount: "10.00",
      freight: "20.00",
      insurance: "1.00",
      other: "2.00",
      ipi: "3.00",
      icmsSt: "4.00",
    };
    v.invoice.total = "320.00";
    v.items[0]!.orderItemId = approvedOrder().items[0]!.id;
    const r = await api.createReceipt(v);
    expect(r.items[0]).toMatchObject({
      acquisitionCost: "320.00",
      unitCostPerDose: "16.0000",
      priceVariancePercent: 6.7,
    });
    expect(
      (await api.alerts({ unitId })).items.some((a) => a.kind === "receipt_price_above_order" && a.entityId === r.id),
    ).toBe(true);
  });
  it.each(["supplier", "unit", "status", "balance"])("valida item do pedido: %s", async (mode) => {
    const v = receipt(),
      o = approvedOrder();
    v.items[0]!.orderItemId = o.items[0]!.id;
    if (mode === "supplier") o.supplier.id = supplyId(203);
    if (mode === "unit") o.unitId = admin().units[1]!.id;
    if (mode === "status") o.status = "draft";
    if (mode === "balance") o.items[0]!.receivedDoses = 90;
    await expect(api.createReceipt(v)).rejects.toMatchObject({
      code: mode === "balance" ? "purchase.over_received" : "validation_failed",
    });
  });
});
describe("controle duplo e saídas", () => {
  it("estorno aprova com outra pessoa, escreve reversal e libera a chave", async () => {
    const r = await api.createReceipt(receipt());
    const q = await api.requestReversal(r.id, { reason: "Entrada em duplicidade" });
    await expect(api.approveRequest(q.id, {})).rejects.toMatchObject({ code: "stock.self_approval" });
    await createStockMock(manager()).approveRequest(q.id, {});
    expect((await api.receipt(r.id)).reversed).not.toBeNull();
    invariant();
    await api.createReceipt(receipt());
  });
  it("estorno retira também bloqueios do próprio recebimento", async () => {
    const v = receipt();
    v.arrivalTemperatureC = 9;
    const r = await api.createReceipt(v),
      q = await api.requestReversal(r.id, { reason: "Digitação incorreta" });
    await createStockMock(manager()).approveRequest(q.id, {});
    expect(
      getStockState(admin())
        .blocks.filter((b) => b.receiptId === r.id)
        .every((b) => b.dosesRemaining === 0),
    ).toBe(true);
  });
  it("revalida reversibilidade ao aprovar sem efeitos parciais", async () => {
    const r = await api.createReceipt(receipt()),
      q = await api.requestReversal(r.id, { reason: "Duplicidade" });
    await api.recordLoss({ unitId, lotId: r.items[0]!.lots[0]!.lot.id, doses: 1, reason: "broken" });
    const before = structuredClone(getStockState(admin()));
    await expect(createStockMock(manager()).approveRequest(q.id, {})).rejects.toMatchObject({
      code: "stock.receipt_not_reversible",
    });
    expect(getStockState(admin())).toEqual(before);
  });
  it("devolução retira do bloqueio após aprovação", async () => {
    const v = receipt();
    v.arrivalTemperatureC = 9;
    const r = await api.createReceipt(v),
      b = getStockState(admin()).blocks.find((b) => b.receiptId === r.id)!;
    const q = await api.requestReturn({
      unitId,
      supplierId: r.supplier.id,
      receiptId: r.id,
      returnInvoiceKey: key(777),
      reason: "Devolução por temperatura",
      lines: [{ lotId: b.lot.id, doses: 2, blockId: b.id }],
    });
    await createStockMock(manager()).approveRequest(q.id, {});
    expect(getStockState(admin()).movements.at(-1)).toMatchObject({
      kind: "return_to_supplier",
      onHandDelta: -2,
      blockedDelta: -2,
    });
  });
  it("saldo inicial só cria movimento e lote ao aprovar, correção muda validade", async () => {
    const openingSession = { ...admin(), activeUnitId: admin().units[1]!.id };
    const openingApi = createStockMock(openingSession);
    const approver = createStockMock({ ...openingSession, user: manager().user });
    const q = await openingApi.requestOpening({
      unitId: openingSession.activeUnitId,
      reason: "Implantação",
      lines: [
        { productId: supplyId(101), lotNumber: "NOVO", expiresOn: "2027-12-31", doses: 30, unitCostPerDose: "0.1234" },
      ],
    });
    expect(getStockState(admin()).lots.some((l) => l.lotNumber === "NOVO")).toBe(false);
    await approver.approveRequest(q.id, {});
    invariant();
    const l = getStockState(admin()).lots.find((l) => l.lotNumber === "NOVO")!;
    const fix = await openingApi.requestExpiryCorrection(l.id, {
      expiresOn: "2028-01-31",
      reason: "Correção de digitação",
    });
    await approver.approveRequest(fix.id, {});
    expect(getStockState(admin()).lots.find((v) => v.id === l.id)?.expiresOn).toBe("2028-01-31");
  });
  it("perda acumula por lote e dia; acima bloqueia até aprovação", async () => {
    const id = firstLot().id;
    expect((await api.recordLoss({ unitId, lotId: id, doses: 10, reason: "broken" })).outcome).toBe("posted");
    invariant();
    const r = await api.recordLoss({ unitId, lotId: id, doses: 1, reason: "broken" });
    expect(r.outcome).toBe("pending_approval");
    expect((await api.balances({ unitId })).items.find((b) => b.lot.id === id)?.blocked).toBe(1);
    invariant();
    await createStockMock(manager()).approveRequest(r.request!.id, {});
    await expect(createStockMock(manager()).approveRequest(r.request!.id, {})).rejects.toMatchObject({
      code: "stock.request_decided",
    });
  });
  it("perdas consideram devoluções no dia e reiniciam no dia civil da unidade", async () => {
    const l = firstLot(),
      q = await api.requestReturn({
        unitId,
        supplierId: supplyId(201),
        returnInvoiceKey: key(),
        reason: "Devolução",
        lines: [{ lotId: l.id, doses: 10 }],
      });
    await createStockMock(manager()).approveRequest(q.id, {});
    const loss = await api.recordLoss({ unitId, lotId: l.id, doses: 1, reason: "broken" });
    expect(loss.outcome).toBe("pending_approval");
    suppliesMockControls.now = "2026-11-14T03:00:00Z";
    expect((await api.recordLoss({ unitId, lotId: l.id, doses: 1, reason: "broken" })).outcome).toBe("posted");
  });
  it("rejeição exige motivo e devolve doses não vencidas ao disponível", async () => {
    const r = await api.recordLoss({ unitId, lotId: firstLot().id, doses: 11, reason: "broken" });
    const other = createStockMock(manager());
    await expect(other.rejectRequest(r.request!.id, { reason: "" })).rejects.toMatchObject({
      code: "validation_failed",
    });
    await other.rejectRequest(r.request!.id, { reason: "Contagem corrigida" });
    expect(getStockState(admin()).blocks.find((b) => b.id === r.request!.lines[0]!.blockId)!.dosesRemaining).toBe(0);
  });
  it("bloqueio manual só libera com a permissão da origem; vencido nunca libera", async () => {
    const b = await api.createBlock({ unitId, lotId: firstLot().id, doses: 5, reason: "Conferência" });
    invariant();
    await api.releaseBlock(b.id, { doses: 5, note: "Conferido" });
    invariant();
    const expired = getStockState(admin()).lots.find((l) => l.expiresOn < "2026-11-13")!,
      e = await api.createBlock({ unitId, lotId: expired.id, doses: 2, reason: "Vencimento" });
    await expect(api.releaseBlock(e.id, { doses: 2, note: "Liberar" })).rejects.toMatchObject({
      code: "stock.lot_expired",
    });
    await api.recordLoss({ unitId, lotId: expired.id, blockId: e.id, doses: 2, reason: "expired" });
  });
  it("descarte de bloqueio de qualidade exige qualidade e perda pendente não libera", async () => {
    const b = await api.createBlock({
      unitId,
      lotId: firstLot().id,
      doses: 5,
      origin: "temperature_excursion",
      reason: "Temperatura",
    });
    const nurse = createStockMock(getMockSession("aplicador"));
    await expect(nurse.releaseBlock(b.id, { doses: 1, note: "Teste" })).rejects.toMatchObject({
      code: "stock.block_origin_forbidden",
    });
    // ADR-0045 etapa 4: o descarte do bloqueio de temperatura é só pela avaliação técnica (nem quem libera usa a perda).
    await expect(
      nurse.recordLoss({ unitId, lotId: b.lot.id, blockId: b.id, doses: 1, reason: "broken" }),
    ).rejects.toMatchObject({ code: "stock.evaluation_required" });
    await expect(
      api.recordLoss({ unitId, lotId: b.lot.id, blockId: b.id, doses: 1, reason: "broken" }),
    ).rejects.toMatchObject({ code: "stock.evaluation_required" });
    const p = await api.recordLoss({ unitId, lotId: firstLot().id, doses: 11, reason: "broken" });
    await expect(api.releaseBlock(p.request!.lines[0]!.blockId!, { doses: 1, note: "Teste" })).rejects.toMatchObject({
      code: "stock.block_origin_forbidden",
    });
  });
  it("saldo insuficiente e sinal incorreto nunca alteram o razão", async () => {
    await expect(api.createBlock({ unitId, lotId: firstLot().id, doses: 101, reason: "Teste" })).rejects.toMatchObject({
      code: "stock.insufficient_available",
    });
    expect(() =>
      post(getStockState(admin()), admin(), { unitId, lot: firstLot(), kind: "entry", onHandDelta: -1 }),
    ).toThrow();
  });
  it("vencido nunca reserva", () => {
    const l = getStockState(admin()).lots.find((l) => l.expiresOn < "2026-11-13")!;
    expect(() =>
      post(getStockState(admin()), admin(), { unitId, lot: l, kind: "reserve", onHandDelta: 0, reservedDelta: 1 }),
    ).toThrowError(expect.objectContaining({ code: "stock.lot_expired" }));
  });
});
describe("recolhimentos, inventário, mínimos e permissões", () => {
  it("recolhimento bloqueia em várias unidades, entradas futuras e mantém vencidos ao encerrar", async () => {
    post(getStockState(admin()), admin(), {
      unitId: admin().units[1]!.id,
      lot: firstLot(),
      kind: "opening",
      onHandDelta: 50,
    });
    const l = firstLot(),
      r = await api.createRecall({ vaccineId: l.product.vaccineId, lotNumber: l.lotNumber, reason: "Alerta da rede" });
    expect(r.affectedBalances).toBe(2);
    invariant();
    suppliesMockControls.now = "2027-01-01T15:00:00Z";
    await api.endRecall(r.id, { reason: "Fim do alerta" });
    expect(
      getStockState(admin())
        .blocks.filter((b) => b.recallId === r.id)
        .every((b) => b.dosesRemaining > 0),
    ).toBe(true);
  });
  it("encerrar recolhimento libera lotes não vencidos", async () => {
    const l = firstLot(),
      r = await api.createRecall({ manufacturer: l.product.manufacturer, lotNumber: l.lotNumber, reason: "Alerta" });
    await api.endRecall(r.id, { reason: "Encerrado" });
    expect(
      getStockState(admin())
        .blocks.filter((b) => b.recallId === r.id)
        .every((b) => !b.dosesRemaining),
    ).toBe(true);
  });
  it("inventário cego captura esperado no instante e não conta movimentos posteriores duas vezes", async () => {
    const inv = await api.openInventory({ unitId });
    await expect(api.openInventory({ unitId })).rejects.toMatchObject({ code: "stock.inventory_open" });
    const rows = (await api.balances({ unitId })).items;
    const counts = rows.map((b) => ({ lotId: b.lot.id, countedDoses: b.onHand + 1 }));
    const saved = await api.saveCounts(inv.id, { version: inv.version, counts });
    expect(saved.counts.every((c) => c.expectedDoses === null && c.difference === null)).toBe(true);
    const l = firstLot();
    await api.recordLoss({ unitId, lotId: l.id, doses: 2, reason: "broken" });
    invariant();
    const submitted = await api.submitInventory(inv.id, { version: saved.version });
    expect(submitted.canApprove).toBe(false);
    expect(submitted.counts[0]!.expectedDoses).toBeNull();
    const other = createStockMock(manager()),
      detail = await other.inventory(inv.id);
    expect(detail.canApprove).toBe(true);
    expect(detail.counts.every((c) => c.difference === 1)).toBe(true);
    await expect(api.approveInventory(inv.id, { version: detail.version })).rejects.toMatchObject({
      code: "stock.self_approval",
    });
    await other.approveInventory(inv.id, { version: detail.version });
    expect(balance(getStockState(admin()), admin(), unitId, l).onHand).toBe(99);
  });
  it("contadores anteriores continuam impedidos após substituição da contagem", async () => {
    const inv = await api.openInventory({ unitId }),
      rows = (await api.balances({ unitId })).items,
      counts = rows.map((b) => ({ lotId: b.lot.id, countedDoses: b.onHand }));
    const saved = await api.saveCounts(inv.id, { version: inv.version, counts });
    const other = createStockMock(manager()),
      edited = await other.saveCounts(inv.id, { version: saved.version, counts });
    const sub = await other.submitInventory(inv.id, { version: edited.version });
    expect((await api.inventory(inv.id)).canApprove).toBe(false);
    await expect(api.approveInventory(inv.id, { version: sub.version })).rejects.toMatchObject({
      code: "stock.self_approval",
    });
  });
  it("lote encontrado só entra no saldo na aprovação; versão e parcial", async () => {
    const inv = await api.openInventory({ unitId });
    const saved = await api.saveCounts(inv.id, {
      version: inv.version,
      counts: [
        { newLot: { productId: supplyId(101), lotNumber: "ENCONTRADO", expiresOn: "2028-01-01" }, countedDoses: 5 },
      ],
    });
    expect(getStockState(admin()).lots.some((l) => l.lotNumber === "ENCONTRADO")).toBe(false);
    await expect(
      api.saveCounts(inv.id, { version: inv.version, counts: [{ lotId: firstLot().id, countedDoses: 1 }] }),
    ).rejects.toMatchObject({ code: "resource.version_conflict" });
    const counted = await api.saveCounts(inv.id, {
      version: saved.version,
      counts: (await api.balances({ unitId })).items.map((b) => ({ lotId: b.lot.id, countedDoses: b.onHand })),
    });
    const sub = await api.submitInventory(inv.id, { version: counted.version });
    await createStockMock(manager()).approveInventory(inv.id, { version: sub.version });
    expect(getStockState(admin()).lots.some((l) => l.lotNumber === "ENCONTRADO")).toBe(true);
  });
  it("mínimo substitui tabela inteira e compara disponível", async () => {
    await api.updateMinimums({ unitId, minimums: [{ vaccineId: supplyId(1), minDoses: 1000 }] });
    const rows = (await api.summary({ unitId })).items;
    expect(rows[0]!.belowMinimum).toBe(true);
    expect(rows[1]!.minimumDoses).toBeNull();
  });
  it("alertas não incluem fornecedores e rede exige permissão de rede", async () => {
    expect((await api.alerts({ unitId })).items.some((a) => a.entityType === "supplier")).toBe(false);
    const nurse = createStockMock(getMockSession("aplicador"));
    expect((await nurse.alerts({ unitId })).items.some((a) => a.entityType === "supplier")).toBe(false);
    await expect(nurse.networkSummary()).rejects.toMatchObject({ code: "access.forbidden" });
    expect((await createStockMock(getMockSession("financeiro")).networkSummary()).items.length).toBeGreaterThan(0);
  });
  it.each(["recepcao", "auditor", "financeiro"] as const)("perfil %s não altera estoque", async (profile) => {
    const other = createStockMock(getMockSession(profile));
    await expect(other.createReceipt(receipt())).rejects.toMatchObject({ code: "access.forbidden" });
    await expect(other.openInventory({ unitId })).rejects.toMatchObject({ code: "access.forbidden" });
  });
  it("isolamento de tenant, unidades e cópias", async () => {
    const a = await api.balances({ unitId });
    a.items[0]!.onHand = 0;
    expect((await api.balances({ unitId })).items[0]!.onHand).toBe(100);
    await expect(createStockMock(manager()).balances({ unitId: admin().units[1]!.id })).rejects.toMatchObject({
      code: "validation_failed",
      problem: { errors: [{ path: "unitId", message: expect.any(String) }] },
    });
    const s = admin();
    s.tenant.id = supplyId(8888);
    expect(getStockState(s)).not.toBe(getStockState(admin()));
  });
});

it("alerta divergência entre bloqueios e razão e desaparece após reconciliação", async () => {
  const db = getStockState(admin()),
    b = db.blocks[0]!;
  b.dosesRemaining--;
  try {
    expect((await api.alerts({ unitId })).items).toContainEqual(
      expect.objectContaining({ kind: "ledger_divergence", severity: "critical", entityId: b.lot.id }),
    );
  } finally {
    b.dosesRemaining++;
  }
  expect((await api.alerts({ unitId })).items.some((a) => a.kind === "ledger_divergence")).toBe(false);
});
it("recolhimento semeado não deixa doses disponíveis", async () => {
  const rows = (await api.balances({ unitId })).items.filter((b) => b.recallActive);
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.every((b) => b.available === 0 && b.blocked === b.onHand)).toBe(true);
});
