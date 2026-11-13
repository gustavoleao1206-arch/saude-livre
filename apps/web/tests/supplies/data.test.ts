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
    for (const s of rows) expect(C.SupplierListItemSchema.safeParse(s).success).toBe(true);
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
    getSuppliesStore(admin).orders[2]!.total = "19000.00";
    expect((await createPurchasesMock(session).get(supplyId(302))).splitOrderWarning).toBe(true);
    const db = getSuppliesStore(admin);
    db.orders[0]!.unitId = admin.units[1]!.id;
    await expect(createPurchasesMock(manager).get(supplyId(301))).rejects.toMatchObject({ code: "resource.not_found" });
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

describe("paridade C-09 e contratos 0.4.2", () => {
  function reviewer() {
    const session = structuredClone(manager);
    session.user.id = supplyId(888);
    suppliesMockControls.memberships[session.user.id] = [
      { roleId: roleIds.unit_manager, unitId: session.activeUnitId },
    ];
    return session;
  }
  it.each(["inactive", "expired", "missing"] as const)("aprovação revalida fornecedor %s", async (state) => {
    const db = getSuppliesStore(admin);
    if (state === "inactive") db.suppliers[0]!.status = "inactive";
    else db.suppliers[0]!.licenseValidUntil = state === "expired" ? "2020-01-01" : null;
    await expect(purchases().approve(supplyId(302), { version: 1 })).rejects.toMatchObject({
      code: state === "inactive" ? "supplier.inactive" : "supplier.license_expired",
    });
    expect(db.orders[1]!.status).toBe("submitted");
    expect(db.orders[1]!.version).toBe(1);
  });
  it.each(C.PURCHASE_ORDER_STATUSES)("soma fracionamento: %s", async (status) => {
    const session = reviewer();
    const db = getSuppliesStore(admin);
    const target = db.orders[1]!;
    const other = { ...structuredClone(db.orders[0]!), total: "19000.00", status };
    db.orders = [target, other];
    const expected = !["draft", "cancelled"].includes(status);
    expect((await createPurchasesMock(session).get(target.id)).splitOrderWarning).toBe(expected);
  });
  it("limita janela, fornecedor, unidade e total do próprio pedido no aviso", async () => {
    const session = reviewer();
    const db = getSuppliesStore(admin);
    const target = db.orders[1]!;
    const other = { ...structuredClone(db.orders[2]!), total: "19000.00" };
    db.orders = [target, other];
    const view = () => createPurchasesMock(session).get(target.id);
    expect((await view()).splitOrderWarning).toBe(true);
    other.created.at = "2026-10-14T11:59:59Z";
    expect((await view()).splitOrderWarning).toBe(false);
    other.created.at = "2026-10-14T12:00:00Z";
    expect((await view()).splitOrderWarning).toBe(true);
    other.supplier.id = supplyId(202);
    expect((await view()).splitOrderWarning).toBe(false);
    other.supplier.id = target.supplier.id;
    other.unitId = admin.units[1]!.id;
    expect((await view()).splitOrderWarning).toBe(false);
    other.unitId = target.unitId;
    target.total = "20000.01";
    expect((await view()).splitOrderWarning).toBe(false);
    target.total = "20000.00";
    expect((await view()).splitOrderWarning).toBe(true);
    expect((await purchases().get(target.id)).splitOrderWarning).toBe(false); // sem limite
    db.limits.find((l) => l.roleId === roleIds.unit_manager)!.configured = false;
    expect((await view()).splitOrderWarning).toBe(false);
    db.limits.find((l) => l.roleId === roleIds.unit_manager)!.configured = true;
    session.permissions = session.permissions.filter((p) => p !== "purchases.approve");
    expect((await view()).splitOrderWarning).toBe(false);
  });
  it.each(C.PURCHASE_ORDER_STATUSES.filter((s) => s !== "submitted"))(
    "%s não traz bloqueio nem aviso",
    async (status) => {
      const session = reviewer();
      const db = getSuppliesStore(admin);
      db.orders[2]!.total = "19000.00";
      const order = db.orders.find((o) => o.status === status)!;
      expect(await createPurchasesMock(session).get(order.id)).toMatchObject({
        approvalBlockedBy: null,
        splitOrderWarning: false,
      });
    },
  );
  it.each([true, false])("rejeita R$ 25 mil com alçada de 20 mil ou sem alçada (%s)", async (configured) => {
    const session = reviewer();
    const db = getSuppliesStore(admin);
    db.orders[1]!.total = "25000.00";
    db.limits.find((l) => l.roleId === roleIds.unit_manager)!.configured = configured;
    const api = createPurchasesMock(session);
    const view = await api.get(supplyId(302));
    expect(view.allowedActions).toContain("reject");
    expect(view.allowedActions).not.toContain("approve");
    expect((await api.reject(view.id, { version: 1, reason: "Rever orçamento" })).status).toBe("draft");
  });
  it.each(["inactive", "expired", "missing"] as const)(
    "edita rascunho sem revalidar fornecedor atual %s",
    async (state) => {
      const db = getSuppliesStore(admin);
      if (state === "inactive") db.suppliers[0]!.status = "inactive";
      else db.suppliers[0]!.licenseValidUntil = state === "expired" ? "2020-01-01" : null;
      const edited = await purchases().update(supplyId(301), {
        version: 1,
        supplierId: supplyId(201),
        notes: "Nova observação",
      });
      expect(edited.notes).toBe("Nova observação");
      await expect(purchases().update(edited.id, { version: 2, supplierId: supplyId(203) })).rejects.toMatchObject({
        code: "supplier.license_expired",
      });
    },
  );
  it("editorIds exclui criador, inclui editor e só acrescenta submetedor na rejeição", async () => {
    const o = await purchases().create(input());
    const ownEdit = await purchases().update(o.id, { version: 1, notes: "Minha edição" });
    expect(ownEdit.editorIds).toEqual([]);
    const edited = await createPurchasesMock(manager).update(o.id, { version: 2, notes: "Outra edição" });
    expect(edited.editorIds).toEqual([manager.user.id]);
    const submitted = await createPurchasesMock(financeWithWrite()).submit(o.id, { version: 3 });
    expect(submitted.editorIds).toEqual([manager.user.id]);
    const rejected = await createPurchasesMock(reviewer()).reject(o.id, { version: 4, reason: "Rever itens" });
    expect(rejected.editorIds).toEqual([manager.user.id, finance.user.id]);
    expect(rejected.submitted).toEqual(submitted.submitted);
    const resubmitted = await createPurchasesMock(manager).submit(o.id, { version: 5 });
    expect(resubmitted.editorIds).toEqual(rejected.editorIds);
    expect((await createPurchasesMock(finance).get(o.id)).approvalBlockedBy).toBe("author");
  });
  it("rejeitar pedido submetido pelo criador não duplica criador em editorIds", async () => {
    const o = await createPurchasesMock(manager).create(input());
    await createPurchasesMock(manager).submit(o.id, { version: 1 });
    expect((await purchases().reject(o.id, { version: 2, reason: "Revisar pedido" })).editorIds).toEqual([]);
  });
  it("usa nome fantasia e depois razão social, inclusive após atualização do fornecedor", async () => {
    expect((await purchases().get(supplyId(301))).supplier.name).toBe("Fornecedor Exemplo 1");
    await suppliers().update(supplyId(201), { version: 1, tradeName: null });
    expect((await purchases().get(supplyId(301))).supplier.name).toBe("Distribuidora Sintética 1");
    expect((await purchases().list({})).items[0]!.supplier.name).toBe("Distribuidora Sintética 1");
  });
  it.each([
    [{ unitId: supplyId(999) }, "unitId"],
    [{ supplierId: supplyId(999) }, "supplierId"],
    [{ items: [{ productId: supplyId(999), packs: 1, packPrice: "1.00" }] }, "items.0.productId"],
  ])("erros de referências ausentes: %s", async (change, path) => {
    await expect(purchases().create({ ...input(), ...change })).rejects.toMatchObject({
      code: "validation_failed",
      problem: { errors: [{ path }] },
    });
  });
  it("criação exige escrita na unidade ativa antes de validar a unidade do corpo", async () => {
    const s = getMockSession();
    s.permissions = s.permissions.filter((p) => p !== "purchases.write");
    for (const unitId of [s.activeUnitId, s.units[1]!.id]) {
      await expect(createPurchasesMock(s).create({ ...input(), unitId })).rejects.toMatchObject({
        code: "access.forbidden",
      });
    }
  });
  it("unidade sem escrita recusa criação no campo unitId; sem leitura oculta pedido", async () => {
    const s = reviewer();
    await expect(createPurchasesMock(s).create({ ...input(), unitId: admin.units[1]!.id })).rejects.toMatchObject({
      code: "validation_failed",
      problem: { errors: [{ path: "unitId" }] },
    });
    getSuppliesStore(admin).orders[0]!.unitId = admin.units[1]!.id;
    await expect(createPurchasesMock(s).get(supplyId(301))).rejects.toMatchObject({ code: "resource.not_found" });
    expect((await createPurchasesMock(s).list({ unitId: admin.units[1]!.id })).items).toEqual([]);
  });
  it.each(["product", "vaccine"])("item de %s inativo usa caminho do item", async (kind) => {
    const db = getSuppliesStore(admin);
    if (kind === "product") db.products[0]!.status = "inactive";
    else db.vaccines[0]!.status = "inactive";
    await expect(purchases().create(input())).rejects.toMatchObject({
      code: "catalog.product_inactive",
      problem: { errors: [{ path: "items.0.productId" }] },
    });
    expect((await purchases().submit(supplyId(301), { version: 1 })).status).toBe("submitted");
  });
  it("submissão ainda revalida licença", async () => {
    getSuppliesStore(admin).suppliers[0]!.licenseValidUntil = null;
    await expect(purchases().submit(supplyId(301), { version: 1 })).rejects.toMatchObject({
      code: "supplier.license_expired",
    });
  });
  it("PATCH sem mudança recusa com caminho vazio e não sobe versão", async () => {
    const db = getSuppliesStore(admin);
    const cases = [
      () => purchases().update(supplyId(301), { version: 1, notes: db.orders[0]!.notes }),
      () => catalog().updateVaccine(supplyId(1), { version: 1, name: db.vaccines[0]!.name }),
      () => catalog().updateProduct(supplyId(101), { version: 1, tradeName: db.products[0]!.tradeName }),
      () => suppliers().update(supplyId(201), { version: 1, corporateName: db.suppliers[0]!.corporateName }),
    ];
    for (const call of cases)
      await expect(call()).rejects.toMatchObject({
        code: "validation_failed",
        problem: { errors: [{ path: "", message: "Nenhuma alteração para salvar" }] },
      });
    for (const row of [db.orders[0], db.vaccines[0], db.products[0], db.suppliers[0]]) expect(row?.version).toBe(1);
  });
  it("situação idêntica e primeiro uso não incrementam versão", async () => {
    expect((await catalog().reactivateVaccine(supplyId(1), { version: 1 })).version).toBe(1);
    expect((await catalog().reactivateProduct(supplyId(101), { version: 1 })).version).toBe(1);
    expect((await suppliers().reactivate(supplyId(201), { version: 1 })).version).toBe(1);
    await purchases().create(input());
    expect(await catalog().getProduct(supplyId(102))).toMatchObject({ version: 1, locked: true });
  });
  it("ordena alçadas pelo nome nos dois retornos", async () => {
    const names = ["Administrador", "Financeiro", "Gerente"];
    expect((await purchases().approvalLimits()).items.map((l) => l.roleName)).toEqual(names);
    expect((await purchases().updateApprovalLimits({ limits: [] })).items.map((l) => l.roleName)).toEqual(names);
  });
  it("HPV4 e HPV9 diferem; só vacina ignora acentos e todas as buscas ignoram caixa", async () => {
    const hpv4 = await catalog().createVaccine({ name: "HPV4", route: "oral" });
    await catalog().createVaccine({ name: "HPV9", route: "oral" });
    expect((await catalog().listVaccines({ q: "hpv4" })).items.map((v) => v.id)).toEqual([hpv4.id]);
    await expect(catalog().createVaccine({ name: "hPv4", route: "oral" })).rejects.toMatchObject({
      code: "catalog.name_duplicate",
    });
    expect((await catalog().listVaccines({ q: "TRIPLICE" })).items).toHaveLength(1);
    await catalog().createVaccine({ name: "Outra vacina", abbreviation: "ÁB", route: "oral" });
    expect((await catalog().listVaccines({ q: "áb" })).items).toHaveLength(1);
    expect((await catalog().listVaccines({ q: "ab" })).items).toHaveLength(0);
    expect((await catalog().listProducts({ q: "LABORATORIO" })).items).toHaveLength(0);
    expect((await catalog().listProducts({ q: "LABORATÓRIO" })).items).toHaveLength(6);
    expect((await catalog().listProducts({ q: "SINTETICA" })).items).toHaveLength(0);
    expect((await catalog().listProducts({ q: "SINTÉTICA" })).items).toHaveLength(6);
    expect((await suppliers().list({ q: "SINTETICA" })).items).toHaveLength(0);
    expect((await suppliers().list({ q: "SINTÉTICA" })).items).toHaveLength(4);
    const db = getSuppliesStore(admin);
    db.suppliers[0]!.tradeName = "Comércio Ágil";
    expect((await suppliers().list({ q: "COMERCIO" })).items).toHaveLength(0);
    expect((await suppliers().list({ q: "COMÉRCIO" })).items.map((s) => s.id)).toEqual([supplyId(201)]);
  });
  it("busca documentos pelos dígitos separados do texto, sem vazio que acha tudo", async () => {
    expect((await catalog().listProducts({ q: "7891.2345.67895" })).items.map((p) => p.id)).toEqual([supplyId(101)]);
    expect((await catalog().listProducts({ q: "1.2345.67890.124" })).items.map((p) => p.id)).toEqual([supplyId(105)]);
    expect((await suppliers().list({ q: "11.222.333/0001-81" })).items.map((s) => s.id)).toEqual([supplyId(201)]);
    expect((await catalog().listVaccines({ q: "13" })).items).toEqual([]);
    for (const q of ["...", "---", "999999999"])
      for (const page of [
        await catalog().listVaccines({ q }),
        await catalog().listProducts({ q }),
        await suppliers().list({ q }),
      ])
        expect(page.items).toEqual([]);
  });
  it("lista nunca devolve contato; detalhe devolve", async () => {
    const list = await suppliers().list({});
    for (const row of list.items)
      for (const key of ["contactName", "contactEmail", "contactPhone"]) expect(row).not.toHaveProperty(key);
    expect(await suppliers().get(supplyId(201))).toMatchObject({
      contactName: "Contato fictício",
      contactEmail: "comercial@example.test",
      contactPhone: "+5582999998888",
    });
  });
});
