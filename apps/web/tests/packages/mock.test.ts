import { beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createPackagesMock } from "@/mocks/packages/data";
import { createSalesMock } from "@/mocks/commerce/sales";
import { getSuppliesStore } from "@/mocks/supplies/store";
import { commerceMockControls, getCommerceStore } from "@/mocks/commerce/store";
import { resetApplicationsStore } from "@/mocks/applications/store";
import { reset, admin, reception, manager, input, payer, cid } from "../commerce/fixtures";
import { setupPackage, packageSale } from "./fixtures";
beforeEach(() => {
  reset();
  resetApplicationsStore();
});
it("opções de troca trazem só outras vacinas ativas da linha, em ordem de nome, sem stock.read", async () => {
  const { doses, vaccines } = await packageSale();
  const session = reception();
  expect(session.permissions).not.toContain("stock.read");
  const current = vaccines[0]!;
  const zeta = { ...current, id: cid(8001), name: "Zeta sintética" };
  const alpha = { ...current, id: cid(8002), name: "Alfa sintética" };
  getSuppliesStore(session).vaccines = [
    current,
    zeta,
    { ...current, id: cid(8003), name: "Inativa sintética", status: "inactive" },
    vaccines[2]!,
    alpha,
  ];
  await expect(createPackagesMock(session).swapOptions(doses[0]!.id)).resolves.toEqual({
    entitlementId: doses[0]!.id,
    cardGroup: "hepatitis_b",
    items: [alpha, zeta].map((v) => ({ vaccineId: v.id, vaccineName: v.name })),
  });
});
it("opções de troca ficam vazias quando a vacina não tem linha do cartão", async () => {
  const { doses, vaccines } = await packageSale();
  vaccines[0]!.cardGroup = null;
  await expect(createPackagesMock(reception()).swapOptions(doses[0]!.id)).resolves.toEqual({
    entitlementId: doses[0]!.id,
    cardGroup: null,
    items: [],
  });
});
it("opções de troca recusam dose que não é de pacote", async () => {
  const { doses } = await packageSale();
  delete getCommerceStore(admin()).entitlements.find((d) => d.id === doses[0]!.id)!.package;
  await expect(createPackagesMock(reception()).swapOptions(doses[0]!.id)).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "id", message: "Esta dose não é de pacote" }] },
  });
});
it("opções de troca exigem sales.write na unidade da dose", async () => {
  const { doses } = await packageSale();
  const session = reception();
  const denied = { ...session, permissions: session.permissions.filter((p) => p !== "sales.write") };
  await expect(createPackagesMock(denied).swapOptions(doses[0]!.id)).rejects.toMatchObject({
    code: "access.forbidden",
  });
  getCommerceStore(session).entitlements.find((d) => d.id === doses[0]!.id)!.soldUnitId = cid(8004);
  await expect(createPackagesMock(session).swapOptions(doses[0]!.id)).rejects.toMatchObject({
    code: "resource.not_found",
  });
});
it("catálogo valida nome sem acento, linha, versões imutáveis, conflito e permissões", async () => {
  const { api, pack, vaccines } = await setupPackage();
  await expect(
    api.create({ name: "PÁCOTE SINTÉTICO", items: [{ vaccineId: vaccines[0]!.id, doses: 1 }] }),
  ).rejects.toMatchObject({ code: "package.name_duplicate" });
  await expect(
    api.createVersion(pack.id, {
      version: pack.version,
      items: [{ vaccineId: vaccines[0]!.id, doses: 3, intervalDays: 30 }],
    }),
  ).rejects.toMatchObject({ code: "validation_failed" });
  const next = await api.createVersion(pack.id, {
    version: pack.version,
    items: [{ vaccineId: vaccines[0]!.id, doses: 2 }],
  });
  expect(next.versions.map((v) => v.number)).toEqual([2, 1]);
  expect(next.versions[1]!.totalDoses).toBe(3);
  await expect(api.update(pack.id, { version: 1, name: "Outro" })).rejects.toMatchObject({
    code: "resource.version_conflict",
  });
  const off = await api.deactivate(pack.id, { version: next.version });
  expect((await api.list({ status: "active" })).items).toHaveLength(0);
  expect((await api.reactivate(pack.id, { version: off.version })).status).toBe("active");
  await expect(createPackagesMock(reception()).deactivate(pack.id, { version: 4 })).rejects.toMatchObject({
    code: "access.forbidden",
  });
  vaccines[0]!.cardGroup = null;
  await expect(
    api.create({ name: "Sem linha", items: [{ vaccineId: vaccines[0]!.id, doses: 1 }] }),
  ).rejects.toMatchObject({ problem: { errors: [{ path: "items.0.vaccineId" }] } });
});
it("termos nascem rascunhos, leitores não os recebem, publicação é única", async () => {
  const { api, term } = await setupPackage(false);
  expect((await createPackagesMock(reception()).terms()).items).toEqual([]);
  expect(await api.publishTerm(term.id)).toMatchObject({ current: true, status: "published" });
  await expect(api.publishTerm(term.id)).rejects.toMatchObject({ code: "validation_failed" });
});
it("rascunho exige termo e preço avulso, grava avisos e recusa composição alterada", async () => {
  const { api, pack, vaccines, term } = await setupPackage(false);
  const sales = createSalesMock(reception());
  const v = input({ items: [{ itemKind: "package", itemId: pack.id, beneficiaryPersonId: payer().id, quantity: 1 }] });
  await expect(sales.create(v)).rejects.toMatchObject({
    code: "package.term_missing",
    problem: { errors: [{ path: "items.0.itemId" }] },
  });
  await api.publishTerm(term.id);
  const draft = await sales.create(v);
  expect(draft.items[0]!.package?.warnings).toContain("age_out_of_range");
  await api.createVersion(pack.id, { version: pack.version, items: [{ vaccineId: vaccines[0]!.id, doses: 2 }] });
  await expect(sales.confirm(draft.id, { version: draft.version })).rejects.toMatchObject({
    code: "sale.price_changed",
  });
  getCommerceStore(admin()).prices = getCommerceStore(admin()).prices.filter((p) => p.itemKind !== "vaccine");
  await expect(sales.create(v)).rejects.toMatchObject({ code: "package.vaccine_without_price" });
});
it("confirmação rateia, agenda previsões e gera alertas sem expirar doses", async () => {
  const { sale, doses, sales } = await packageSale();
  expect(doses.map((d) => d.package!.allocatedAmount)).toEqual(["80.00", "80.00", "80.00"]);
  expect(doses.map((d) => d.package!.dueAt)).toEqual(
    C.packageDueDates(
      sale.confirmed!.at,
      [1, 2, 3].map((doseIndex) => ({ position: 1, doseIndex, intervalDays: 30, appliedAt: null })),
    ),
  );
  commerceMockControls.now = "2027-03-01T15:00:00Z";
  expect((await sales.alerts({ unitId: sale.unitId })).items.map((a) => a.kind)).toEqual(
    expect.arrayContaining(["package_dose_overdue", "package_stalled"]),
  );
  expect(
    (await sales.entitlements({ unitId: sale.unitId, saleId: sale.id })).items.every((d) => d.status === "pending"),
  ).toBe(true);
});
it("troca só pela mesma linha e outra pessoa, preserva valores", async () => {
  const { sale, doses, vaccines, sales } = await packageSale();
  const api = createPackagesMock(reception());
  const v = {
    version: sale.version,
    entitlementId: doses[0]!.id,
    vaccineId: vaccines[2]!.id,
    reason: "Trocar vacina por orientação registrada",
  };
  await expect(api.requestSwap(sale.id, v)).rejects.toMatchObject({ code: "package.swap_other_line" });
  const request = await api.requestSwap(sale.id, { ...v, vaccineId: vaccines[1]!.id });
  await expect(sales.approveRequest(request.id, { saleVersion: sale.version })).rejects.toMatchObject({
    code: "access.forbidden",
  });
  await createSalesMock(manager()).approveRequest(request.id, { saleVersion: sale.version });
  const after = (await sales.entitlements({ unitId: sale.unitId, saleId: sale.id })).items[0]!;
  expect(after.vaccineId).toBe(vaccines[1]!.id);
  expect(after.package).toEqual(doses[0]!.package);
});
it.each([false, true])("cancelamento usa doses selecionadas e P4 (aplicada=%s)", async (applied) => {
  const { sale, doses, sales } = await packageSale();
  if (applied) getCommerceStore(admin()).entitlements.find((d) => d.id === doses[0]!.id)!.status = "applied";
  const selected = doses.slice(applied ? 1 : 0).map((d) => d.id);
  const r = await sales.createRequest(sale.id, {
    kind: "cancellation",
    version: sale.version,
    items: [{ itemId: sale.items[0]!.id, quantity: selected.length, entitlementIds: selected }],
    refundPlan: [],
    reason: "Cancelamento solicitado pelo contratante",
  });
  expect(r.items[0]!.amount).toBe(applied ? "140.00" : "240.00");
  await createSalesMock(manager()).approveRequest(r.id, { saleVersion: sale.version });
  const updated = await sales.entitlements({ unitId: sale.unitId, saleId: sale.id });
  expect(updated.items.filter((d) => d.status === "cancelled").map((d) => d.id)).toEqual(selected);
});
it("cancelamento de pacote pago devolve tudo sem aplicação e preserva plano da forma original", async () => {
  const { sale, doses, sales } = await packageSale();
  const paid = await sales.pay(sale.id, { method: "cash", amount: "240.00", tendered: "240.00" });
  const req = await sales.createRequest(sale.id, {
    kind: "cancellation",
    version: paid.version,
    items: [{ itemId: sale.items[0]!.id, quantity: doses.length, entitlementIds: doses.map((d) => d.id) }],
    refundPlan: [{ paymentId: paid.payments[0]!.id, method: "cash", amount: "240.00" }],
    reason: "Desistência de todas as doses do pacote",
  });
  expect(req.refundTotal).toBe("240.00");
  await createSalesMock(manager()).approveRequest(req.id, { saleVersion: paid.version });
  const cancelled = await sales.get(sale.id);
  expect(cancelled.status).toBe("cancelled");
  expect(cancelled.refundPendingTotal).toBe("240.00");
});
it("aplicação depois do pedido impede cancelar dose selecionada sem mutação parcial", async () => {
  const { sale, doses, sales } = await packageSale();
  const req = await sales.createRequest(sale.id, {
    kind: "cancellation",
    version: sale.version,
    items: [{ itemId: sale.items[0]!.id, quantity: doses.length, entitlementIds: doses.map((d) => d.id) }],
    refundPlan: [],
    reason: "Solicitação de cancelamento para teste",
  });
  const db = getCommerceStore(admin());
  db.entitlements.find((d) => d.id === doses[1]!.id)!.status = "applied";
  await expect(createSalesMock(manager()).approveRequest(req.id, { saleVersion: sale.version })).rejects.toMatchObject({
    code: "sale.entitlement_not_cancellable",
  });
  expect(
    (await sales.entitlements({ unitId: sale.unitId, saleId: sale.id })).items.filter((d) => d.status === "cancelled"),
  ).toHaveLength(0);
});
it("troca sem devolução rejeita pacote na saída e na entrada", async () => {
  const { sale, sales, pack } = await packageSale();
  await expect(
    sales.exchange(sale.id, {
      version: sale.version,
      cancel: [{ itemId: sale.items[0]!.id, quantity: 1 }],
      add: [{ itemKind: "package", itemId: pack.id, beneficiaryPersonId: payer().id, quantity: 1 }],
      reason: "Troca de pacote não permitida",
    }),
  ).rejects.toMatchObject({ code: "validation_failed" });
});
it("cancelamento em duas vezes desconta o valor já devolvido", async () => {
  const { sale, doses, sales } = await packageSale();
  const first = await sales.createRequest(sale.id, {
    kind: "cancellation",
    version: sale.version,
    items: [{ itemId: sale.items[0]!.id, quantity: 1, entitlementIds: [doses[0]!.id] }],
    refundPlan: [],
    reason: "Desistência da primeira dose",
  });
  expect(first.items[0]!.amount).toBe("40.00");
  await createSalesMock(manager()).approveRequest(first.id, { saleVersion: sale.version });
  const updated = await sales.get(sale.id);
  const second = await sales.createRequest(sale.id, {
    kind: "cancellation",
    version: updated.version,
    items: [{ itemId: sale.items[0]!.id, quantity: 2, entitlementIds: doses.slice(1).map((d) => d.id) }],
    refundPlan: [],
    reason: "Desistência das doses restantes",
  });
  expect(second.items[0]!.amount).toBe("200.00");
});
it("autor do pedido de troca não aprova mesmo com permissão", async () => {
  const { sale, doses, vaccines } = await packageSale();
  const req = await createPackagesMock(admin()).requestSwap(sale.id, {
    version: sale.version,
    entitlementId: doses[0]!.id,
    vaccineId: vaccines[1]!.id,
    reason: "Pedido sintético com aprovação separada",
  });
  await expect(createSalesMock(admin()).approveRequest(req.id, { saleVersion: sale.version })).rejects.toMatchObject({
    code: "sale.self_approval",
  });
});
