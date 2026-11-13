import { beforeEach, describe, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import { createCatalogMock } from "@/mocks/supplies/catalog";
import { createSuppliersMock } from "@/mocks/supplies/suppliers";
import { createPurchasesMock } from "@/mocks/supplies/purchases";
import {
  getSuppliesStore,
  resetSuppliesStore,
  roleIds,
  suppliesMockControls,
  supplyId,
  today,
} from "@/mocks/supplies/store";
const admin = getMockSession();
const finance = getMockSession("financeiro");
const manager = getMockSession("gerente");
const catalog = () => createCatalogMock(admin);
const suppliers = () => createSuppliersMock(admin);
const purchases = () => createPurchasesMock(admin);
const input = () => ({
  unitId: admin.activeUnitId,
  supplierId: supplyId(201),
  items: [
    { productId: supplyId(101), packs: 1, packPrice: "0.10" },
    { productId: supplyId(102), packs: 1, packPrice: "0.20" },
  ],
});
beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T12:00:00Z";
});
describe("catálogo e fornecedores", () => {
  it("semeia contratos, quatro licenças e isola tenants", async () => {
    expect((await catalog().listVaccines({})).items).toHaveLength(4);
    const products = (await catalog().listProducts({})).items;
    expect(products).toHaveLength(6);
    expect(products.some((p) => p.locked)).toBe(true);
    expect(products.some((p) => p.dosesPerVial > 1)).toBe(true);
    const rows = (await suppliers().list({})).items;
    expect(rows.map((s) => s.licenseStatus)).toEqual(["valid", "expiring", "expired", "missing"]);
    for (const s of rows) expect(C.SupplierSchema.safeParse(s).success).toBe(true);
    const other = structuredClone(admin);
    other.tenant.id = supplyId(999);
    await catalog().createVaccine({ name: "Exclusiva", route: "oral" });
    expect((await createCatalogMock(other).listVaccines({})).items).toHaveLength(4);
  });
  it("normaliza nome, GTIN e CNPJ; erros nos campos corretos", async () => {
    await catalog().createVaccine({ name: "Éxemplo Único", route: "oral" });
    await expect(catalog().createVaccine({ name: "exemplo unico", route: "oral" })).rejects.toMatchObject({
      code: "catalog.name_duplicate",
      problem: { errors: [{ path: "name" }] },
    });
    const p = await catalog().getProduct(supplyId(101));
    await expect(catalog().createProduct({ ...p })).rejects.toMatchObject({ code: "catalog.gtin_duplicate" });
    await expect(suppliers().create({ cnpj: "12.abc.345/01de-35", corporateName: "Duplicado" })).rejects.toMatchObject({
      code: "supplier.cnpj_duplicate",
      problem: { errors: [{ path: "cnpj" }] },
    });
  });
  it("valida multidose, faixa, GTIN e trava parcial", async () => {
    const p = await catalog().getProduct(supplyId(102));
    await expect(catalog().updateProduct(p.id, { version: 1, openVialHours: null })).rejects.toMatchObject({
      code: "validation_failed",
      problem: { errors: [{ path: "openVialHours" }] },
    });
    await expect(catalog().updateProduct(p.id, { version: 1, storageMinC: 9 })).rejects.toMatchObject({
      code: "validation_failed",
      problem: { errors: [{ path: "storageMaxC" }] },
    });
    await expect(catalog().updateProduct(p.id, { version: 1, gtin: "12345678" })).rejects.toMatchObject({
      code: "validation_failed",
    });
    await expect(catalog().updateProduct(supplyId(101), { version: 1, dosesPerVial: 2 })).rejects.toMatchObject({
      code: "catalog.locked_after_use",
      problem: { errors: [{ path: "dosesPerVial" }] },
    });
    expect((await catalog().updateProduct(supplyId(101), { version: 1, tradeName: "Novo nome" })).tradeName).toBe(
      "Novo nome",
    );
  });
  it("confere versão e vacina desativada no campo vaccineId", async () => {
    await catalog().deactivateVaccine(supplyId(1), { version: 1 });
    await expect(catalog().updateVaccine(supplyId(1), { version: 1, name: "Outro" })).rejects.toMatchObject({
      code: "resource.version_conflict",
    });
    const p = await catalog().getProduct(supplyId(101));
    await expect(catalog().createProduct({ ...p, gtin: null })).rejects.toMatchObject({
      code: "catalog.product_inactive",
      problem: { errors: [{ path: "vaccineId" }] },
    });
    await catalog().deactivateProduct(p.id, { version: 1 });
    await expect(catalog().reactivateProduct(p.id, { version: 2 })).rejects.toMatchObject({
      code: "catalog.product_inactive",
    });
  });
  it("paginação, busca e filtros", async () => {
    const first = await catalog().listProducts({ limit: 2 });
    const next = await catalog().listProducts({ limit: 2, cursor: first.nextCursor! });
    expect(next.items.some((p) => first.items.some((f) => f.id === p.id))).toBe(false);
    expect((await catalog().listProducts({ status: "inactive" })).items).toHaveLength(1);
    expect((await suppliers().list({ licenseStatus: "expired" })).items).toHaveLength(1);
    expect((await suppliers().list({ q: "12.abc.345/01de-35" })).items).toHaveLength(1);
    expect((await catalog().listVaccines({ q: "influenza" })).items).toHaveLength(1);
  });
  it("só permissões de rede gerem cadastros e alçadas", async () => {
    const session = structuredClone(admin);
    session.networkPermissions = [];
    await expect(createCatalogMock(session).createVaccine({ name: "Tentativa", route: "oral" })).rejects.toMatchObject({
      code: "access.forbidden",
    });
    await expect(createSuppliersMock(session).deactivate(supplyId(201), { version: 1 })).rejects.toMatchObject({
      code: "access.forbidden",
    });
    await expect(createPurchasesMock(session).approvalLimits()).rejects.toMatchObject({ code: "access.forbidden" });
  });
  it("licença usa hoje no fuso da unidade", () => {
    suppliesMockControls.now = "2026-11-14T01:00:00Z";
    expect(today(admin)).toBe("2026-11-13");
  });
});
describe("pedidos e alçadas", () => {
  it("calcula total, copia CNPJ e trava apresentação no primeiro uso", async () => {
    const o = await purchases().create(input());
    expect(o.total).toBe("0.30");
    expect(o.buyerCnpj).toBe(admin.units[0]!.legalEntityCnpj);
    expect(o.items[1]!.dosesPerPack).toBe(100);
    expect((await catalog().getProduct(supplyId(102))).locked).toBe(true);
    expect(C.PurchaseOrderSchema.safeParse(o).success).toBe(true);
  });
  it.each([203, 204])("licença %s bloqueia criação", async (id) => {
    await expect(purchases().create({ ...input(), supplierId: supplyId(id) })).rejects.toMatchObject({
      code: "supplier.license_expired",
      problem: { errors: [{ path: "supplierId" }] },
    });
  });
  it("fornecedor e produto inativos; falha não grava nem trava itens", async () => {
    await suppliers().deactivate(supplyId(201), { version: 1 });
    await expect(purchases().create(input())).rejects.toMatchObject({ code: "supplier.inactive" });
    await suppliers().reactivate(supplyId(201), { version: 2 });
    await expect(
      purchases().create({
        ...input(),
        items: [...input().items, { productId: supplyId(106), packs: 1, packPrice: "1" }],
      }),
    ).rejects.toMatchObject({ code: "catalog.product_inactive", problem: { errors: [{ path: "items.2.productId" }] } });
    expect((await catalog().getProduct(supplyId(102))).locked).toBe(false);
    expect(getSuppliesStore(admin).orders).toHaveLength(8);
  });
  it("não duplica itens e exige 1 a 50", async () => {
    for (const items of [
      [],
      [input().items[0]!, input().items[0]!],
      Array.from({ length: 51 }, () => input().items[0]!),
    ])
      await expect(purchases().create({ ...input(), items })).rejects.toMatchObject({ code: "validation_failed" });
  });
  it("fluxo entre perfis, rejeição com motivo, nova submissão, aprovação e envio", async () => {
    const author = createPurchasesMock(manager);
    const o = await author.create(input());
    const submitted = await author.submit(o.id, { version: o.version });
    await expect(author.approve(o.id, { version: submitted.version })).rejects.toMatchObject({
      code: "purchase.self_approval",
    });
    expect((await purchases().list({ awaitingMyApproval: "true" })).items.map((i) => i.id)).toContain(o.id);
    await expect(purchases().reject(o.id, { version: submitted.version, reason: "x" })).rejects.toMatchObject({
      code: "validation_failed",
    });
    const rejected = await purchases().reject(o.id, { version: submitted.version, reason: "Revisar quantidades" });
    expect(rejected.status).toBe("draft");
    expect(rejected.lastRejection?.reason).toBe("Revisar quantidades");
    const resubmitted = await author.submit(o.id, { version: rejected.version });
    const approved = await purchases().approve(o.id, { version: resubmitted.version });
    expect(approved.status).toBe("approved");
    expect((await author.send(o.id, { version: approved.version })).status).toBe("sent");
  });
  it("criador, editor e submetedor jamais aprovam", async () => {
    const o = await purchases().create(input());
    const edited = await createPurchasesMock(manager).update(o.id, { version: 1, notes: "Editado" });
    const submitted = await createPurchasesMock(financeWithWrite()).submit(o.id, { version: edited.version });
    for (const session of [admin, manager, finance])
      expect((await createPurchasesMock(session).get(submitted.id)).approvalBlockedBy).toBe("author");
  });
  it("quatro bloqueios e maior alçada de vários vínculos", async () => {
    const o = getSuppliesStore(admin).orders[1]!;
    expect((await createPurchasesMock(manager).get(o.id)).approvalBlockedBy).toBe("author");
    expect((await createPurchasesMock(getMockSession("auditor")).get(o.id)).approvalBlockedBy).toBe("no_permission");
    const custom = structuredClone(manager);
    custom.user.id = supplyId(888);
    expect((await createPurchasesMock(custom).get(o.id)).approvalBlockedBy).toBe("no_limit_configured");
    suppliesMockControls.memberships[custom.user.id] = [{ roleId: roleIds.unit_manager, unitId: custom.activeUnitId }];
    o.total = "25000.00";
    expect((await createPurchasesMock(custom).get(o.id)).approvalBlockedBy).toBe("over_limit");
    suppliesMockControls.memberships[custom.user.id]!.push({ roleId: roleIds.finance, unitId: null });
    expect((await createPurchasesMock(custom).get(o.id)).approvalBlockedBy).toBeNull();
  });
  it("atualiza tabela inteira e diferencia três estados", async () => {
    const changed = await purchases().updateApprovalLimits({
      limits: [
        { roleId: roleIds.network_admin, maxTotal: null },
        { roleId: roleIds.finance, maxTotal: "200.00" },
      ],
    });
    expect(changed.items.find((l) => l.roleId === roleIds.unit_manager)?.configured).toBe(false);
    expect(changed.items.find((l) => l.roleId === roleIds.network_admin)?.maxTotal).toBeNull();
    expect(changed.items.find((l) => l.roleId === roleIds.finance)?.maxTotal).toBe("200.00");
  });
  it("aviso de fracionamento em 30 dias e isolamento de unidade", async () => {
    const session = structuredClone(manager);
    session.user.id = supplyId(888);
    suppliesMockControls.memberships[session.user.id] = [
      { roleId: roleIds.unit_manager, unitId: session.activeUnitId },
    ];
    getSuppliesStore(admin).orders[0]!.total = "19000.00";
    expect((await createPurchasesMock(session).get(supplyId(302))).splitOrderWarning).toBe(true);
    const db = getSuppliesStore(admin);
    db.orders[0]!.unitId = admin.units[1]!.id;
    await expect(createPurchasesMock(manager).get(supplyId(301))).rejects.toMatchObject({ code: "access.forbidden" });
  });
  it("cancelamento antes de receber, encerramento parcial e versão", async () => {
    const cancelled = await purchases().cancel(supplyId(301), { version: 1, reason: "Demanda encerrada" });
    expect(cancelled.cancelled?.reason).toBe("Demanda encerrada");
    await expect(purchases().submit(cancelled.id, { version: cancelled.version })).rejects.toMatchObject({
      code: "purchase.invalid_transition",
    });
    await expect(purchases().cancel(supplyId(305), { version: 1, reason: "Teste" })).rejects.toMatchObject({
      code: "purchase.invalid_transition",
    });
    const closed = await purchases().close(supplyId(305), { version: 1, reason: "Sem entrega restante" });
    expect(closed.status).toBe("closed");
    await expect(purchases().close(closed.id, { version: 1, reason: "Outra ação" })).rejects.toMatchObject({
      code: "resource.version_conflict",
    });
  });
  it("edição substitui itens e só em rascunho", async () => {
    const o = await purchases().create(input());
    const edited = await purchases().update(o.id, {
      version: 1,
      items: [{ productId: supplyId(101), packs: 2, packPrice: "0.1234" }],
    });
    expect(edited.items).toHaveLength(1);
    expect(edited.total).toBe("0.25");
    await purchases().submit(o.id, { version: 2 });
    await expect(purchases().update(o.id, { version: 3, notes: "Outro" })).rejects.toMatchObject({
      code: "purchase.invalid_transition",
    });
  });
});
function financeWithWrite() {
  const s = structuredClone(finance);
  s.permissions.push("purchases.write");
  return s;
}

it("total fora do contrato retorna erro de campo e não altera a loja", async () => {
  await expect(
    purchases().create({
      ...input(),
      items: [{ productId: supplyId(102), packs: 100000, packPrice: "9999999999.9999" }],
    }),
  ).rejects.toMatchObject({ code: "validation_failed", problem: { errors: [{ path: "items.0.packPrice" }] } });
  expect(getSuppliesStore(admin).orders).toHaveLength(8);
  expect(getSuppliesStore(admin).products[1]!.locked).toBe(false);
});
