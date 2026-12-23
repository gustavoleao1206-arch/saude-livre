// API fictícia da automação do estoque (ADR-0045 etapa 2; 0.51.0): as mesmas regras da API real
// (apps/api/test/supplies/stock-automation.e2e.test.ts), sobre a massa sintética de src/mocks/supplies.
import { beforeEach, describe, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createStockMock } from "@/mocks/supplies/stock";
import { getStockState, post } from "@/mocks/supplies/stock-state";
import { resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { admin, receipt, unitId } from "./fixtures";

let api: ReturnType<typeof createStockMock>;
beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
  api = createStockMock(admin());
});

/** GTIN da apresentação sintética 1 (a única com GTIN na massa). */
const GTIN = "07891234567895";
const lot = (n: string) => getStockState(admin()).lots.find((l) => l.lotNumber === n)!;
const yymmdd = (iso: string) => iso.slice(2).replaceAll("-", "");
const codes = (r: C.StockScanResult) => r.warnings.map((w) => w.code);

describe("leitura do código (scan)", () => {
  it("GS1 com parênteses: apresentação, lote com saldo e disponível, sem avisos", async () => {
    const l = lot("DEMO-1");
    const r = await api.scan({ unitId, code: `(01)${GTIN}(17)${yymmdd(l.expiresOn)}(10)demo-1` });
    expect(r.reading).toMatchObject({ format: "gs1", gtin: GTIN, lot: "demo-1", expiresOn: l.expiresOn });
    expect(r.products.map((p) => p.id)).toEqual([supplyId(101)]);
    expect(r.lots).toEqual([
      expect.objectContaining({ onHand: 100, available: 100, expired: false, expiryMismatch: false, blockOrigins: [] }),
    ]);
    expect(r.lots[0]!.lot.id).toBe(l.id);
    expect(r.warnings).toEqual([]);
  });

  it("forma do leitor com o separador trocado por texto: lote bloqueado avisa e diz a origem", async () => {
    const l = lot("DEMO-7");
    const r = await api.scan({ unitId, code: `]d201${GTIN}10DEMO-7<GS>17${yymmdd(l.expiresOn)}` });
    expect(r.reading).toMatchObject({ lot: "DEMO-7", expiresOn: l.expiresOn, problems: [] });
    expect(r.lots[0]).toMatchObject({ blocked: 20, available: 80, blockOrigins: ["pending_loss"] });
    expect(codes(r)).toEqual(["lot_blocked"]);
  });

  it("lote digitado à mão: o vencido avisa e não tem disponível", async () => {
    const r = await api.scan({ unitId, code: " demo-4 " });
    expect(r.reading.format).toBe("unknown");
    expect(r.lots[0]).toMatchObject({ expired: true, available: 0 });
    expect(r.lots[0]!.lot.lotNumber).toBe("DEMO-4");
    expect(codes(r)).toEqual(["lot_expired"]);
  });

  it("validade diferente da cadastrada, GTIN fora do cadastro e lote inexistente avisam", async () => {
    expect(codes(await api.scan({ unitId, code: `(01)${GTIN}(17)301231(10)DEMO-1` }))).toEqual(["expiry_mismatch"]);
    const unknown = await api.scan({ unitId, code: "7891000315507" });
    expect([unknown.products, unknown.lots, codes(unknown)]).toEqual([[], [], ["gtin_unknown"]]);
    expect(codes(await api.scan({ unitId, code: "XYZ999" }))).toEqual(["lot_not_found"]);
    // O GTIN restringe o lote à apresentação: o DEMO-2 é de outra.
    expect(codes(await api.scan({ unitId, code: `(01)${GTIN}(10)DEMO-2` }))).toEqual(["lot_not_found"]);
  });

  it("só o GTIN: os lotes da apresentação com saldo na unidade, em FEFO, sem avisos", async () => {
    const r = await api.scan({ unitId, code: GTIN.slice(1) });
    expect(r.reading.format).toBe("gtin");
    expect(r.lots.length).toBeGreaterThan(1);
    expect(r.lots.every((x) => x.lot.product.id === supplyId(101) && x.onHand > 0)).toBe(true);
    const expiries = r.lots.map((x) => x.lot.expiresOn);
    expect(expiries).toEqual([...expiries].sort());
    expect(r.lots.map((x) => x.lot.lotNumber)).toEqual(expect.arrayContaining(["DEMO-1", "DEMO-4", "DEMO-7"]));
    expect(r.warnings).toEqual([]);
  });

  it("unidade fora da sessão e código vazio são recusados", async () => {
    await expect(api.scan({ unitId: supplyId(999), code: "DEMO-1" })).rejects.toMatchObject({
      problem: { code: "validation_failed" },
    });
    await expect(api.scan({ unitId, code: "" })).rejects.toMatchObject({ problem: { code: "validation_failed" } });
  });
});

describe("casamento da nota e códigos do fornecedor", () => {
  async function learn(code = "VAC-101") {
    const input = receipt();
    input.items[0]!.supplierCode = code;
    return api.createReceipt(input);
  }
  const match = (items: C.StockReceiptMatchRequest["items"], supplierId = supplyId(201)) =>
    api.matchReceiptItems({ unitId, supplierId, items });

  it("o recebimento memoriza o código; o casamento o usa com a unidade comercial", async () => {
    const r = await learn();
    const list = await api.supplierCodes({ supplierId: supplyId(201) });
    expect(list.items).toEqual([
      expect.objectContaining({
        code: "VAC-101",
        commercialUnit: "pack",
        lastReceiptId: r.id,
        supplier: { id: supplyId(201), name: "Fornecedor Exemplo 1" },
      }),
    ]);
    expect(list.items[0]!.product.id).toBe(supplyId(101));
    expect(list.items[0]!.confirmed.name).toBe(admin().user.name);
    expect((await match([{ supplierCode: "VAC-101" }])).items[0]).toMatchObject({
      productId: supplyId(101),
      matchedBy: "supplier_code",
      commercialUnit: "pack",
      conflict: false,
      suggestions: [],
      consumable: null,
    });
    // O código é do fornecedor: em outro, não vale.
    expect((await match([{ supplierCode: "VAC-101" }], supplyId(202))).items[0]!.productId).toBeNull();
  });

  it("GTIN e registro ANVISA escolhem; votos diferentes viram conflito; o inativo não entra", async () => {
    await learn();
    const [byGtin, byAnvisa, conflict, inactive] = (
      await match([
        { gtin: "7891234567895" },
        { anvisaCode: "1234567890121" },
        { supplierCode: "VAC-101", anvisaCode: "1234567890121" },
        { anvisaCode: "1234567890125" },
      ])
    ).items;
    expect(byGtin).toMatchObject({ productId: supplyId(101), matchedBy: "gtin", commercialUnit: null });
    expect(byAnvisa).toMatchObject({ productId: supplyId(102), matchedBy: "anvisa" });
    expect(conflict).toMatchObject({ productId: null, matchedBy: null, conflict: true });
    expect(conflict!.suggestions.map((s) => s.id).sort()).toEqual([supplyId(101), supplyId(102)]);
    expect(inactive).toMatchObject({ productId: null, conflict: false, suggestions: [] });
  });

  it("o nome só sugere (até 5), nunca escolhe; fornecedor desconhecido é recusado", async () => {
    const [item] = (await match([{ description: "Apresentação Sintética 3" }])).items;
    expect(item).toMatchObject({ productId: null, matchedBy: null, conflict: false });
    expect(item!.suggestions.length).toBeGreaterThan(0);
    expect(item!.suggestions.length).toBeLessThanOrEqual(5);
    await expect(match([{ description: "x" }], supplyId(999))).rejects.toMatchObject({
      problem: { code: "validation_failed" },
    });
  });

  it("desfaz o vínculo (só quem gere o catálogo); o segundo pedido não acha", async () => {
    await learn();
    const [link] = (await api.supplierCodes({})).items;
    const semCatalogo = createStockMock({
      ...admin(),
      networkPermissions: admin().networkPermissions.filter((p) => p !== "stock.catalog.manage"),
    });
    await expect(semCatalogo.removeSupplierCode(link!.id)).rejects.toMatchObject({
      problem: { code: "access.forbidden" },
    });
    await expect(api.removeSupplierCode(link!.id)).resolves.toBeUndefined();
    expect((await api.supplierCodes({})).items).toEqual([]);
    await expect(api.removeSupplierCode(link!.id)).rejects.toMatchObject({ problem: { code: "resource.not_found" } });
    expect((await match([{ supplierCode: "VAC-101" }])).items[0]!.productId).toBeNull();
  });
});

describe("central de reservas", () => {
  it("as reservas da semente com os avisos, as doses por vacina e nenhum reservado sem dono", async () => {
    const r = await api.reservations({ unitId });
    expect(r.summary).toEqual({
      reservations: 3,
      withAlerts: 2,
      byAlert: { appointment_inactive: 0, past_appointment: 1, expires_before_appointment: 1, lot_blocked: 1 },
    });
    expect(r.rows.map((x) => [x.lot.lotNumber, x.patientName, x.alerts])).toEqual([
      ["DEMO-6", "Ana Exemplo Lima", ["past_appointment", "lot_blocked"]],
      ["DEMO-3", "Maria Sintética da Silva", []],
      ["DEMO-3", "João Fictício Souza", ["expires_before_appointment"]],
    ]);
    expect(r.mismatches).toEqual([]);
    expect(r.truncated).toBe(false);
    const vaccineId = lot("DEMO-3").product.vaccineId;
    const balances = await api.balances({ unitId });
    const available = balances.items
      .filter((b) => b.lot.product.vaccineId === vaccineId && b.daysToExpiry >= 0)
      .reduce((n, b) => n + b.available, 0);
    expect(r.byVaccine).toEqual([expect.objectContaining({ vaccineId, reserved: 3, next7Days: 1, available })]);
  });

  it("o filtro de aviso só filtra as linhas; sem patients.read o nome não vem", async () => {
    const r = await api.reservations({ unitId, alert: "past_appointment" });
    expect([r.summary.reservations, r.rows.length]).toEqual([3, 1]);
    const semPacientes = createStockMock({
      ...admin(),
      permissions: admin().permissions.filter((p) => p !== "patients.read"),
    });
    expect((await semPacientes.reservations({ unitId })).rows.map((x) => x.patientName)).toEqual([null, null, null]);
  });

  it("agendamento cancelado avisa; reserva no razão sem dono aparece em mismatches", async () => {
    const db = getStockState(admin());
    db.reservations[0]!.appointmentStatus = "cancelled";
    const l = lot("DEMO-1");
    post(db, admin(), { unitId, lot: l, kind: "reserve", onHandDelta: 0, reservedDelta: 1 });
    const r = await api.reservations({ unitId });
    expect(r.summary.byAlert.appointment_inactive).toBe(1);
    expect(r.mismatches).toEqual([
      expect.objectContaining({
        unitId,
        balanceReserved: 1,
        activeReservations: 0,
        lot: expect.objectContaining({ id: l.id }),
      }),
    ]);
  });
});

describe("central de saídas", () => {
  it("a perda entra com o motivo, a origem e os totais; o saldo inicial fica sem custo", async () => {
    const l = lot("DEMO-1");
    await api.recordLoss({ unitId, lotId: l.id, doses: 2, reason: "broken" });
    const page = await api.outflows({ unitId });
    expect(page.financial).toBe(true);
    expect(page.to).toBe("2026-11-13");
    expect(page.from).toBe("2026-10-14");
    const loss = page.items.find((o) => o.lot.id === l.id)!;
    expect(loss).toMatchObject({
      class: "loss",
      lossReason: "broken",
      doses: 2,
      unitCost: null,
      cost: null,
      dosesWithoutCost: 2,
    });
    expect(loss.recordedBy?.name).toBe(admin().user.name);
    const totals = page.totals.find((t) => t.class === "loss")!;
    expect(totals.doses).toBeGreaterThanOrEqual(2);
    expect(totals.dosesWithoutCost).toBeGreaterThanOrEqual(2);
    const onlyLoss = await api.outflows({ unitId, class: "loss" });
    expect(onlyLoss.items.every((o) => o.class === "loss")).toBe(true);
    // Os totais são do período inteiro, não da classe filtrada.
    expect(onlyLoss.totals).toEqual(page.totals);
  });

  it("sem stock.costs.read não há custo; período invertido ou longo demais é recusado", async () => {
    const semCusto = createStockMock({
      ...admin(),
      permissions: admin().permissions.filter((p) => p !== "stock.costs.read"),
    });
    await api.recordLoss({ unitId, lotId: lot("DEMO-1").id, doses: 1, reason: "broken" });
    const page = await semCusto.outflows({ unitId });
    expect(page.financial).toBe(false);
    expect(page.items.every((o) => o.cost === null && o.unitCost === null)).toBe(true);
    expect(page.totals.every((t) => t.cost === null)).toBe(true);
    for (const q of [
      { from: "2026-11-13", to: "2026-11-01" },
      { from: "2025-01-01", to: "2026-11-13" },
    ])
      await expect(api.outflows({ unitId, ...q })).rejects.toMatchObject({ problem: { code: "validation_failed" } });
  });
});
