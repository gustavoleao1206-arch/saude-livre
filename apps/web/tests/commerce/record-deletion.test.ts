import { beforeEach, expect, it } from "vitest";
import { createCashMock } from "@/mocks/commerce/cash";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { createSalesMock } from "@/mocks/commerce/sales";
import { balance, cents, commerceMockControls, getCommerceStore } from "@/mocks/commerce/store";
import { admin, cid, invariants, manager, reception, reset } from "./fixtures";
beforeEach(reset);
const other = () => ({ ...admin(), user: { ...admin().user, id: cid(9999), name: "Outra pessoa exemplo" } });
const reverse = (key: string) => createFinanceMock(other()).reverseTransfer(key, { reason: "Conta incorreta" });
it.each([null, "80.00", "100.00", "120.00"])(
  "estorna depósito recebido em %s na ordem inversa sem saldo negativo no trânsito",
  async (received) => {
    const api = createFinanceMock(admin()),
      db = getCommerceStore(admin());
    const before = new Map(db.accounts.map((a) => [a.id, balance(db, a.id)]));
    const t = await api.createTransfer({
      kind: "deposit",
      fromAccountId: cid(101),
      toAccountId: cid(200),
      amount: "100.00",
    });
    if (received !== null)
      await createFinanceMock(other()).confirmDeposit(t.id, { receivedAmount: received, note: "Diferença conferida" });
    const originals = db.movements.filter((m) => m.refId === t.id || m.refId === `${t.id}:receive`);
    const third = { ...other(), user: { ...other().user, id: cid(9998) } };
    const result = await createFinanceMock(third).reverseTransfer(t.id, { reason: "Conta incorreta" });
    expect(result.status).toBe("reversed");
    expect(result.reversed).toMatchObject({ userId: third.user.id, reason: "Conta incorreta" });
    const reversals = db.movements.filter((m) => m.refId === t.id && m.kind === "reversal");
    expect(reversals.map((m) => m.reversesId)).toEqual(
      originals
        .slice()
        .reverse()
        .map((m) => m.id),
    );
    for (const m of reversals)
      expect(cents(m.amount)).toBe(-cents(originals.find((o) => o.id === m.reversesId)!.amount));
    for (const account of db.accounts) expect(balance(db, account.id)).toBe(before.get(account.id));
    const statement = await api.statement(cid(200), {});
    if (received !== null)
      expect(statement.items.some((m) => m.kind === "reversal" && m.transferId === t.id)).toBe(true);
    invariants();
  },
);
it("transfere e estorna; autor, repetição e saldo insuficiente recusam sem mudar o razão", async () => {
  const api = createFinanceMock(admin()),
    db = getCommerceStore(admin());
  const t = await api.createTransfer({
    kind: "transfer",
    fromAccountId: cid(200),
    toAccountId: cid(101),
    amount: "10",
  });
  await expect(api.reverseTransfer(t.id, { reason: "Conta incorreta" })).rejects.toMatchObject({
    code: "finance.self_approval",
  });
  await reverse(t.id);
  const before = structuredClone(db);
  await expect(reverse(t.id)).rejects.toMatchObject({ code: "finance.invalid_transition" });
  expect(db).toEqual(before);
  const second = await api.createTransfer({
    kind: "transfer",
    fromAccountId: cid(200),
    toAccountId: cid(101),
    amount: "999999",
  });
  await api.createTransfer({
    kind: "deposit",
    fromAccountId: cid(101),
    toAccountId: cid(200),
    amount: db.accounts.find((a) => a.id === cid(101))!.balance!,
  });
  const exhausted = structuredClone(db);
  await expect(reverse(second.id)).rejects.toMatchObject({ code: "finance.insufficient_balance" });
  expect(db).toEqual(exhausted);
});
it("quem confirmou não estorna; motivo tem entre 3 e 300 caracteres", async () => {
  const api = createFinanceMock(admin());
  const t = await api.createTransfer({ kind: "deposit", fromAccountId: cid(101), toAccountId: cid(200), amount: "10" });
  await createFinanceMock(other()).confirmDeposit(t.id, { receivedAmount: "10", note: null });
  await expect(reverse(t.id)).rejects.toMatchObject({ code: "finance.self_approval" });
  await expect(api.reverseTransfer(t.id, { reason: "ab" })).rejects.toMatchObject({ code: "validation_failed" });
  await expect(api.reverseTransfer(t.id, { reason: "a".repeat(301) })).rejects.toMatchObject({
    code: "validation_failed",
  });
});
it("recusa estorno com 403 sem permissão de aprovação antes de validar o motivo, sem mudar o razão", async () => {
  const api = createFinanceMock(admin()),
    db = getCommerceStore(admin());
  const t = await api.createTransfer({
    kind: "transfer",
    fromAccountId: cid(200),
    toAccountId: cid(101),
    amount: "10",
  });
  const session = other();
  const denied = createFinanceMock({
    ...session,
    permissions: session.permissions.filter((p) => p !== "finance.approve"),
    networkPermissions: session.networkPermissions.filter((p) => p !== "finance.approve"),
  });
  const before = structuredClone(db);
  for (const reason of ["Conta incorreta", "ab"])
    await expect(denied.reverseTransfer(t.id, { reason })).rejects.toMatchObject({
      code: "access.forbidden",
      status: 403,
    });
  expect(db).toEqual(before);
});
it("exige permissão nas duas contas, com rede para conta sem unidade", async () => {
  const api = createFinanceMock(admin()),
    db = getCommerceStore(admin());
  const t = await api.createTransfer({
    kind: "transfer",
    fromAccountId: cid(200),
    toAccountId: cid(101),
    amount: "10",
  });
  const local = {
    ...manager(),
    permissions: [...manager().permissions, "finance.approve" as const],
    networkPermissions: [],
  };
  db.accounts.find((a) => a.id === cid(200))!.unitId = null;
  await expect(createFinanceMock(local).reverseTransfer(t.id, { reason: "Conta incorreta" })).rejects.toMatchObject({
    code: "resource.not_found",
  });
  db.accounts.find((a) => a.id === cid(200))!.unitId = local.activeUnitId;
  await expect(
    createFinanceMock({
      ...local,
      permissions: local.permissions.filter((p) => p !== "finance.approve"),
    }).reverseTransfer(t.id, { reason: "Conta incorreta" }),
  ).rejects.toMatchObject({ code: "access.forbidden", status: 403 });
  db.accounts.find((a) => a.id === cid(101))!.unitId = cid(9997);
  await expect(createFinanceMock(local).reverseTransfer(t.id, { reason: "Conta incorreta" })).rejects.toMatchObject({
    code: "resource.not_found",
  });
  db.accounts.find((a) => a.id === cid(101))!.unitId = local.activeUnitId;
  expect((await createFinanceMock(local).reverseTransfer(t.id, { reason: "Conta incorreta" })).status).toBe("reversed");
});
it("preço agendado cancela de forma idempotente e libera a vigência sem virar preço atual", async () => {
  const api = createSalesMock(admin());
  const input = {
    itemKind: "service" as const,
    itemId: cid(500),
    unitId: admin().activeUnitId,
    price: "123.00",
    validFrom: "2026-12-01T12:00:00.000Z",
  };
  const p = await api.createPrice(input);
  const cancelled = await api.cancelPrice(p.id);
  expect(cancelled.cancelled?.userId).toBe(admin().user.id);
  expect(await api.cancelPrice(p.id)).toEqual(cancelled);
  const replacement = await api.createPrice({ ...input, price: "456.00" });
  commerceMockControls.now = "2026-12-01T13:00:00Z";
  const current = await api.currentPrices({ unitId: admin().activeUnitId! });
  expect(current.items.find((p) => p.itemId === cid(500))?.price).toBe("456.00");
  await expect(api.cancelPrice(replacement.id)).rejects.toMatchObject({ code: "sale.price_in_effect" });
  expect(await api.cancelPrice(p.id)).toEqual(cancelled);
});
it("cancelamento de preço exige gestão de rede e cancelado sozinho não entra em vigor", async () => {
  const api = createSalesMock(admin());
  const p = await api.createPrice({
    itemKind: "service",
    itemId: cid(500),
    unitId: null,
    price: "9999",
    validFrom: "2026-12-01T12:00:00.000Z",
  });
  const local = {
    ...admin(),
    networkPermissions: admin().networkPermissions.filter((p) => p !== "sales.prices.manage"),
  };
  await expect(createSalesMock(local).cancelPrice(p.id)).rejects.toMatchObject({ code: "access.forbidden" });
  await api.cancelPrice(p.id);
  commerceMockControls.now = "2026-12-01T13:00:00Z";
  expect(
    (await api.currentPrices({ unitId: admin().activeUnitId! })).items.find((p) => p.itemId === cid(500))?.price,
  ).not.toBe("9999.00");
  expect(
    (await api.priceHistory({ itemKind: "service", itemId: cid(500) })).items.find((r) => r.id === p.id)?.cancelled,
  ).not.toBeNull();
});

it("fluxo realizado não conta transferência nem seu estorno", async () => {
  const api = createFinanceMock(admin());
  const query = { from: "2026-11-14", to: "2026-11-14", groupBy: "day" as const };
  const before = (await api.cashFlow(query)).totals;
  const t = await api.createTransfer({
    kind: "transfer",
    fromAccountId: cid(200),
    toAccountId: cid(101),
    amount: "100",
  });
  expect((await api.cashFlow(query)).totals).toEqual(before);
  await reverse(t.id);
  expect((await api.cashFlow(query)).totals).toEqual(before);
});
it.each(["80.00", "120.00"])("fluxo realizado devolve diferença de depósito recebido em %s", async (received) => {
  const api = createFinanceMock(admin());
  const query = { from: "2026-11-14", to: "2026-11-14", groupBy: "day" as const };
  const before = (await api.cashFlow(query)).totals;
  const t = await api.createTransfer({
    kind: "deposit",
    fromAccountId: cid(101),
    toAccountId: cid(200),
    amount: "100",
  });
  expect((await api.cashFlow(query)).totals).toEqual(before);
  await createFinanceMock(other()).confirmDeposit(t.id, { receivedAmount: received, note: "Diferença conferida" });
  const arrived = (await api.cashFlow(query)).totals;
  expect(cents(arrived.realizedIn) - cents(before.realizedIn)).toBe(received === "120.00" ? 2000n : 0n);
  expect(cents(arrived.realizedOut) - cents(before.realizedOut)).toBe(received === "80.00" ? 2000n : 0n);
  const third = { ...other(), user: { ...other().user, id: cid(9998) } };
  await createFinanceMock(third).reverseTransfer(t.id, { reason: "Depósito incorreto" });
  const reversed = (await api.cashFlow(query)).totals;
  expect(cents(reversed.realizedIn) - cents(before.realizedIn)).toBe(2000n);
  expect(cents(reversed.realizedOut) - cents(before.realizedOut)).toBe(2000n);
  expect(cents(reversed.realizedIn) - cents(reversed.realizedOut)).toBe(
    cents(before.realizedIn) - cents(before.realizedOut),
  );
});

it("fluxo realizado ignora estorno da sangria ligado ao pedido pelo movimento original", async () => {
  const api = createFinanceMock(admin());
  const cash = createCashMock(reception());
  const query = { from: "2026-11-14", to: "2026-11-14", groupBy: "day" as const };
  const before = (await api.cashFlow(query)).totals;
  const r = await cash.withdraw(cid(600), { amount: "10", note: "Sangria sintética" });
  const pending = await cash.requestReversal(r.id, {
    target: "withdrawal",
    targetId: r.withdrawals.at(-1)!.id,
    reason: "Sangria incorreta",
  });
  await createCashMock(manager()).approveReversal(pending.reversalRequests.at(-1)!.id, {});
  expect((await api.cashFlow(query)).totals).toEqual(before);
});
