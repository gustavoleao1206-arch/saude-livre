import { beforeEach, expect, it } from "vitest";
import { createSalesMock } from "@/mocks/commerce/sales";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { getCommerceStore } from "@/mocks/commerce/store";
import { getMockSession } from "@/mocks/session";
import { newTitle } from "@/mocks/commerce/titles";
import { admin, manager, cid, reset } from "./fixtures";

beforeEach(reset);
const db = () => getCommerceStore(admin());
it("0.6.4: pedido traz a fatura atual, inclusive baixas posteriores ao pedido", async () => {
  const sales = createSalesMock(admin());
  const sale = await sales.get(cid(1020));
  const request = await sales.createRequest(sale.id, {
    kind: "cancellation",
    version: sale.version,
    items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
    refundPlan: [],
    reason: "Cancelar unidade",
  });
  expect(request.customerKind).toBe("company");
  expect(request.invoice.length).toBeGreaterThan(0);
  expect(request.invoice).toEqual(sale.invoice);
  const installment = request.invoice.find((p) => p.status === "open")!;
  await createFinanceMock(admin()).createSettlement({
    accountId: cid(200),
    settledOn: "2026-11-14",
    lines: [{ titleId: installment.titleId, principal: "1.00" }],
  });
  const list = await createSalesMock(manager()).requests({ unitId: sale.unitId, status: "pending" });
  const current = list.items.find((r) => r.id === request.id)!;
  expect(current.invoice.find((p) => p.titleId === installment.titleId)?.settledAmount).toBe("1.00");
  expect(current.invoice).toEqual((await sales.get(sale.id)).invoice);
  expect(list.items.filter((r) => r.customerKind === "person").every((r) => r.invoice.length === 0)).toBe(true);
});
it("0.6.4: nome de quem alterou o valor persiste para outro leitor", async () => {
  const f = createFinanceMock(admin());
  db().titles.find((t) => t.id === cid(1042))!.status = "to_review";
  await f.updateTitle(cid(1042), { version: 1, amount: "100.00" });
  expect((await createFinanceMock(getMockSession("financeiro")).title(cid(1042))).amountChangedBy).toEqual({
    userId: admin().user.id,
    name: admin().user.name,
  });
  const current = await f.title(cid(1042));
  await createFinanceMock(getMockSession("financeiro")).updateTitle(cid(1042), {
    version: current.version,
    description: "Descrição atualizada",
  });
  expect((await f.title(cid(1042))).amountChangedBy).toEqual({ userId: admin().user.id, name: admin().user.name });
});
it("0.6.4: alertas de devolução, depósito e sangria têm o texto e valor da API", async () => {
  const transfer = db().financeTransfers.find((t) => t.status === "in_transit")!;
  transfer.recorded.at = "2026-11-01T12:00:00Z";
  const withdrawal = db().transfers.find((t) => t.kind === "cash_withdrawal" && t.status === "pending_receipt")!;
  withdrawal.created.at = "2026-11-01T12:00:00Z";
  const f = createFinanceMock(admin());
  const alerts = (await f.alerts({})).items;
  const refund = alerts.find((a) => a.kind === "refund_to_pay")!;
  const title = await f.title(refund.refId!);
  expect(refund.message).toBe(`${title.description}: pagar R$ ${title.openAmount.replace(".", ",")}`);
  expect(alerts.find((a) => a.refId === transfer.id)?.message).toBe(
    `Depósito de R$ ${transfer.amount.replace(".", ",")} em trânsito há mais de 2 dias`,
  );
  expect(alerts.find((a) => a.refId === withdrawal.id)?.message).toBe(
    `Sangria de R$ ${withdrawal.amount.replace(".", ",")} em trânsito há mais de 2 dias`,
  );
});
it.each(["open", "settled", "cancelled"] as const)(
  "0.6.4: chave existente pode ser revelada no título %s",
  async (status) => {
    const t = newTitle(db(), admin(), {
      unitId: admin().activeUnitId!,
      origin: "refund",
      direction: "payable",
      amount: "1.00",
      description: "Devolução sintética",
      counterparty: { kind: "other", id: null, name: "Pagador sintético" },
    });
    t.refundId = cid(9001);
    t.status = status;
    db().paymentKeys[t.refundId] = "devolucao@example.test";
    const f = createFinanceMock(admin());
    expect(await f.revealPaymentKey(t.id)).toMatchObject({ titleId: t.id, pixKey: "devolucao@example.test" });
    expect(db().audit.at(-1)).toMatchObject({ action: "finance.payment_key_viewed", refId: t.id });
    delete db().paymentKeys[t.refundId];
    await expect(f.revealPaymentKey(t.id)).rejects.toMatchObject({
      code: "finance.invalid_transition",
      problem: { detail: "Esta devolução não tem chave PIX." },
    });
  },
);
