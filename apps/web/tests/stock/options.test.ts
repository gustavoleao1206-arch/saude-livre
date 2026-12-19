import { beforeEach, expect, it } from "vitest";
import type * as C from "@sl/contracts";
import { createStockMock } from "@/mocks/supplies/stock";
import { getMockSession } from "@/mocks/session";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { admin, manager, unitId, receipt, key, approvedOrder, supplierCnpj } from "./fixtures";
beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
const nurse = () => createStockMock(getMockSession("aplicador"));
const query = () => ({ unitId, issuerCnpj: supplierCnpj });
it("Aplicador consulta opções sem contato nem permissões de fornecedores/compras", async () => {
  const session = getMockSession("aplicador");
  expect(session.permissions).not.toContain("suppliers.read");
  expect(session.permissions).not.toContain("purchases.read");
  const result = await nurse().receiptOptions(query());
  expect(result.supplier).toMatchObject({ id: supplyId(201), status: "active" });
  expect(Object.keys(result.supplier!).sort()).toEqual(["cnpj", "id", "name", "status"]);
  expect(
    result.orderItems.every(
      (i) => i.pendingDoses > 0 && ["approved", "sent", "partially_received"].includes(i.orderStatus),
    ),
  ).toBe(true);
});
it.each(["recepcao", "auditor", "financeiro"] as const)(
  "%s sem recebimento na sessão recebe access.forbidden",
  async (p) => {
    await expect(createStockMock(getMockSession(p)).receiptOptions(query())).rejects.toMatchObject({
      code: "access.forbidden",
    });
  },
);
it("unidade fora da permissão e CNPJ inválido apontam o filtro correto", async () => {
  await expect(nurse().receiptOptions({ ...query(), unitId: admin().units[1]!.id })).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "unitId", message: expect.any(String) }] },
  });
  await expect(nurse().receiptOptions({ ...query(), issuerCnpj: "123" })).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: expect.arrayContaining([expect.objectContaining({ path: "issuerCnpj" })]) },
  });
});
it("fornecedor inexistente retorna nulo e inativo não traz itens", async () => {
  const api = nurse();
  expect(await api.receiptOptions({ ...query(), issuerCnpj: "60701190000104" })).toEqual({
    supplier: null,
    orderItems: [],
    branchPurchase: null,
    ownNote: false,
  });
  getSuppliesStore(admin()).suppliers[0]!.status = "inactive";
  expect(await api.receiptOptions(query())).toMatchObject({ supplier: { status: "inactive" }, orderItems: [] });
  await expect(api.createReceipt(receipt())).rejects.toMatchObject({ code: "supplier.inactive" });
});
it("ADR-0054: a Filial avisa que a compra entra pela Matriz e exige o motivo; nota da rede não é compra", async () => {
  const session = admin();
  const [unit, headOffice] = session.units;
  const branch: C.SessionContext = {
    ...session,
    units: [
      { ...unit!, legalEntityCnpj: "11222333000262" },
      { ...headOffice!, name: "Matriz fictícia", legalEntityCnpj: "11222333000181" },
    ],
  };
  // A semente do estoque nasce com a sessão da Matriz.
  const main = createStockMock(session);
  const api = createStockMock(branch);
  expect(await api.receiptOptions(query())).toMatchObject({
    branchPurchase: { headOfficeUnit: "Matriz fictícia" },
    ownNote: false,
  });
  expect(await api.receiptOptions({ ...query(), issuerCnpj: "11222333000181" })).toMatchObject({ ownNote: true });
  const input = receipt();
  input.invoice.recipientCnpj = "11222333000262";
  await expect(api.createReceipt(input)).rejects.toMatchObject({ code: "stock.receipt_branch_reason_required" });
  expect((await api.createReceipt({ ...input, branchReason: " Urgência " })).branchReason).toBe("Urgência");
  // Na Matriz, o motivo não é pedido nem guardado.
  expect((await main.createReceipt({ ...receipt(77), branchReason: "Sem efeito" })).branchReason).toBeNull();
});
it("fornecedor ativo permite consultar e receber sem quarentena", async () => {
  const api = nurse();
  const options = await api.receiptOptions(query());
  expect(options.orderItems.length).toBeGreaterThan(0);
  const received = await api.createReceipt(receipt());
  expect(received.quarantine).toBe(false);
  expect(received.items.flatMap((item) => item.lots).every((lot) => lot.blockedDoses === 0)).toBe(true);
  expect((await api.blocks({ unitId })).items.some((block) => block.receiptId === received.id)).toBe(false);
});
it("filtra unidade, fornecedor, situação e saldo; parcial e estorno recalculam opções", async () => {
  const api = nurse(),
    input = receipt(),
    order = approvedOrder(),
    itemId = order.items[0]!.id;
  const before = (await api.receiptOptions(query())).orderItems.find((i) => i.itemId === itemId)!;
  input.items[0]!.orderItemId = itemId;
  const received = await api.createReceipt(input);
  expect((await api.receiptOptions(query())).orderItems.find((i) => i.itemId === itemId)).toMatchObject({
    pendingDoses: before.pendingDoses - 20,
    receivedDoses: before.receivedDoses + 20,
    orderStatus: "partially_received",
  });
  const reversal = await api.requestReversal(received.id, { reason: "Duplicidade sintética" });
  await createStockMock(manager()).approveRequest(reversal.id, {});
  expect((await api.receiptOptions(query())).orderItems.find((i) => i.itemId === itemId)).toMatchObject({
    pendingDoses: before.pendingDoses,
    receivedDoses: before.receivedDoses,
  });
  for (const patch of [
    { unitId: admin().units[1]!.id },
    { supplier: { ...order.supplier, id: supplyId(202) } },
    { status: "draft" as const },
  ]) {
    const original = structuredClone(order);
    Object.assign(order, patch);
    expect((await api.receiptOptions(query())).orderItems.some((i) => i.itemId === itemId)).toBe(false);
    Object.assign(order, original);
  }
  order.items[0]!.receivedDoses = order.items[0]!.doses;
  expect((await api.receiptOptions(query())).orderItems.some((i) => i.itemId === itemId)).toBe(false);
});
it("Aplicador devolve a partir do recebimento e não pode escolher fornecedor isolado", async () => {
  const api = nurse(),
    r = await api.createReceipt(receipt());
  const data = {
    unitId,
    supplierId: r.supplier.id,
    returnInvoiceKey: key(999),
    reason: "Devolução sintética",
    lines: [{ lotId: r.items[0]!.lots[0]!.lot.id, doses: 2 }],
  };
  await expect(api.requestReturn(data)).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "receiptId", message: expect.any(String) }] },
  });
  const request = await api.requestReturn({ ...data, receiptId: r.id });
  await createStockMock(manager()).approveRequest(request.id, {});
  expect((await api.movements({ unitId, kind: "return_to_supplier" })).items[0]).toMatchObject({
    onHandDelta: -2,
    receiptId: r.id,
  });
});
