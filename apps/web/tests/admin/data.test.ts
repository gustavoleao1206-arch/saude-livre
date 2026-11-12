import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
// Comportamento da fachada FICTÍCIA (testes de componente e API fictícia dos E2E). A camada real,
// que chama a API, é testada em tests/api/admin-data-layer.test.ts. Mesmos nomes de features/admin/data.
import { createAdminData } from "@/mocks/admin/data";
import { getMockSession } from "@/mocks/session";
import { adminStore as db, mockId, resetAdminStore } from "@/mocks/admin/store";
import { ProblemError } from "@/lib/api/problem";
const api = () => createAdminData(getMockSession());
async function settle<T>(promise: Promise<T>) {
  const observed = promise.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  await vi.runAllTimersAsync();
  const result = await observed;
  if ("error" in result) throw result.error;
  return result.value;
}
async function code(promise: Promise<unknown>, expected: C.ProblemCode) {
  const result = settle(promise).catch((error) => error);
  const error = await result;
  expect(error).toBeInstanceOf(ProblemError);
  expect((error as ProblemError).code).toBe(expected);
}
beforeEach(() => {
  resetAdminStore();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());
describe("Camada administrativa", () => {
  it("valida toda a massa com contratos e CNPJ alfanumérico real", () => {
    expect(C.LegalEntitySchema.array().parse(db.entities)).toHaveLength(2);
    expect(db.entities.every((e) => C.isValidCnpj(e.cnpj))).toBe(true);
    expect(db.entities.some((e) => /[A-Z]/.test(e.cnpj))).toBe(true);
    expect(C.UnitSchema.array().parse(db.units)).toHaveLength(5);
    expect(C.UserSchema.array().parse(db.users)).toHaveLength(25);
    expect(C.RoleSchema.array().parse(db.roles)).toHaveLength(7);
    expect(C.AuditEventSchema.array().parse(db.events)).toHaveLength(60);
  });
  it("tem latência de 250 ms e não entrega referências mutáveis", async () => {
    let done = false;
    const request = api()
      .listUsers()
      .then((value) => {
        done = true;
        return value;
      });
    await vi.advanceTimersByTimeAsync(249);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await request;
    result.items[0]!.name = "Modificado";
    expect(db.users[0]!.name).toBe("Marina Exemplo");
  });
  it("pagina usuários com cursor estável e combina filtros", async () => {
    const first = await settle(api().listUsers({ limit: 10 }));
    const second = await settle(api().listUsers({ cursor: first.nextCursor!, limit: 10 }));
    const third = await settle(api().listUsers({ cursor: second.nextCursor!, limit: 10 }));
    expect(new Set([...first.items, ...second.items, ...third.items].map((u) => u.id)).size).toBe(25);
    expect(third.nextCursor).toBeNull();
    const filtered = await settle(
      api().listUsers({ q: "Bruno", status: "active", unitId: mockId(2, 1), roleId: mockId(4, 2) }),
    );
    expect(filtered.items.map((u) => u.name)).toEqual(["Bruno Modelo"]);
  });
  it("recusa CNPJ e código duplicados e unidade em CNPJ inativo", async () => {
    await code(
      api().createLegalEntity({ cnpj: db.entities[0]!.cnpj, corporateName: "Duplicado" }),
      "organization.cnpj_duplicate",
    );
    const unit = db.units[0]!;
    await code(api().createUnit(unit), "organization.unit_code_duplicate");
    await settle(api().setLegalEntityStatus(unit.legalEntityId, "inactive"));
    await code(api().createUnit({ ...unit, code: "NOVA-01" }), "organization.legal_entity_inactive");
    await code(api().setUnitStatus(unit.id, "active"), "organization.legal_entity_inactive");
  });
  it("não permite modificar CNPJ nem pessoa jurídica da unidade", async () => {
    const entity = await settle(
      api().updateLegalEntity(db.entities[0]!.id, {
        corporateName: "Razão nova",
        cnpj: db.entities[1]!.cnpj,
      } as C.UpdateLegalEntityRequest),
    );
    expect(entity.cnpj).toBe(db.entities[0]!.cnpj);
    const unit = await settle(
      api().updateUnit(db.units[0]!.id, {
        name: "Unidade nova",
        legalEntityId: db.entities[1]!.id,
      } as C.UpdateUnitRequest),
    );
    expect(unit.legalEntityId).toBe(db.entities[0]!.id);
  });
  it("recusa e-mail duplicado, vínculos próprios e último administrador", async () => {
    await code(
      api().createUser({
        name: "Duplicado",
        email: "marina@example.test",
        memberships: [{ roleId: mockId(4, 4), unitId: mockId(2, 1) }],
      }),
      "identity.email_duplicate",
    );
    await code(
      api().replaceMemberships(mockId(1, 1), { memberships: [{ roleId: mockId(4, 4), unitId: mockId(2, 1) }] }),
      "access.cannot_edit_own_memberships",
    );
    await code(api().setUserStatus(mockId(1, 1), "disabled"), "access.last_admin");
    await code(api().resetMfa(mockId(1, 1)), "access.last_admin");
    await code(api().updateRole(mockId(4, 1), { permissions: ["dashboard.view"] }), "access.last_admin");
    expect(db.roles[0]!.permissions).toContain("admin.roles.manage");
  });
  it("limita gerente por unidade e contenção de privilégios", async () => {
    const manager = createAdminData(getMockSession("gerente"));
    expect((await settle(manager.assignableRoles())).items).toEqual([]);
    expect((await settle(manager.assignableRoles({ unitId: mockId(2, 2) }))).items).toEqual([]);
    const allowed = await settle(manager.assignableRoles({ unitId: mockId(2, 1) }));
    expect(allowed.items.every((r) => r.scope === "unit")).toBe(true);
    await code(manager.getUser(mockId(1, 4)), "resource.not_found");
    const admin = db.users[0]!;
    admin.memberships.push({ ...db.users[1]!.memberships[0]!, id: crypto.randomUUID() });
    await code(manager.updateUser(admin.id, { name: "Tentativa" }), "access.cannot_manage_target");
    const target = db.users[5]!;
    target.memberships.push({ ...target.memberships[0]!, id: crypto.randomUUID(), unitId: mockId(2, 2) });
    await code(manager.resetPassword(target.id), "access.cannot_manage_target");
    await code(
      manager.createUser({
        name: "Teste",
        email: "teste@example.test",
        memberships: [{ roleId: mockId(4, 1), unitId: null }],
      }),
      "access.cannot_grant_permission",
    );
  });
  it("recusa próprios dados e concessão de escopo incoerente ou duplicado", async () => {
    await code(api().resetPassword(mockId(1, 1)), "access.cannot_manage_target");
    await code(
      api().replaceMemberships(mockId(1, 4), { memberships: [{ roleId: mockId(4, 4), unitId: null }] }),
      "validation_failed",
    );
    const link = { roleId: mockId(4, 4), unitId: mockId(2, 1) };
    await code(api().replaceMemberships(mockId(1, 4), { memberships: [link, link] }), "validation_failed");
  });
  it("retorna senha apenas na criação/reset e não grava segredo na auditoria ou armazenamento", async () => {
    const created = await settle(
      api().createUser({
        name: "Teste Credencial",
        email: "credencial@example.test",
        memberships: [{ roleId: mockId(4, 4), unitId: mockId(2, 1) }],
      }),
    );
    expect(Date.parse(created.credentials.expiresAt) - Date.now()).toBe(72 * 3600000);
    const reset = await settle(api().resetPassword(created.user.id));
    expect(reset.temporaryPassword).not.toBe(created.credentials.temporaryPassword);
    expect(JSON.stringify(db)).not.toContain(created.credentials.temporaryPassword);
    expect(JSON.stringify(db)).not.toContain(reset.temporaryPassword);
    const retrieved = await settle(api().getUser(created.user.id));
    expect(retrieved).not.toHaveProperty("credentials");
    expect(retrieved.mustChangePassword).toBe(true);
  });
  it("aplica networkOnly, imutabilidade e exclusão em uso", async () => {
    await code(
      api().createRole({ name: "Inválido", scope: "unit", permissions: ["admin.roles.manage"] }),
      "access.network_only_permission",
    );
    await code(api().updateRole(mockId(4, 4), { permissions: ["admin.audit.read"] }), "access.network_only_permission");
    await code(api().updateRole(mockId(4, 4), { name: "Renomeado" }), "role.system_immutable");
    await code(api().deleteRole(mockId(4, 4)), "role.system_immutable");
    const role = await settle(
      api().createRole({ name: "Personalizado", scope: "unit", permissions: ["dashboard.view"] }),
    );
    await settle(api().replaceMemberships(mockId(1, 4), { memberships: [{ roleId: role.id, unitId: mockId(2, 1) }] }));
    await code(api().deleteRole(role.id), "role.in_use");
    expect((await settle(api().getRole(role.id))).memberCount).toBe(1);
    await settle(
      api().replaceMemberships(mockId(1, 4), { memberships: [{ roleId: mockId(4, 4), unitId: mockId(2, 1) }] }),
    );
    await settle(api().deleteRole(role.id));
    await code(api().getRole(role.id), "resource.not_found");
  });
  it("filtra auditoria, pagina sem repetição e limita o período inclusive sem até", async () => {
    const auditor = createAdminData(getMockSession("auditor"));
    const first = await settle(auditor.listAuditEvents({ limit: 10 }));
    const second = await settle(auditor.listAuditEvents({ cursor: first.nextCursor!, limit: 10 }));
    expect(first.items[0]!.occurredAt > second.items[0]!.occurredAt).toBe(true);
    expect(new Set([...first.items, ...second.items].map((e) => e.id)).size).toBe(20);
    const event = first.items[0]!;
    const filtered = await settle(
      auditor.listAuditEvents({
        action: event.action,
        outcome: event.outcome,
        actorUserId: event.actor!.userId,
        unitId: event.unitId!,
        entityType: event.entityType!,
        from: "2026-11-01T00:00:00Z",
        to: "2026-11-07T23:59:59Z",
      }),
    );
    expect(filtered.items).toContainEqual(event);
    await code(
      auditor.listAuditEvents({ from: "2020-01-01T00:00:00Z", to: "2026-01-01T00:00:00Z" }),
      "validation_failed",
    );
    await code(auditor.listAuditEvents({ from: "2020-01-01T00:00:00Z" }), "validation_failed");
    await code(auditor.listUsers(), "access.forbidden");
    expect((await settle(auditor.userOptions({ q: "bruno" }))).items).toEqual([
      { id: mockId(1, 2), name: "Bruno Modelo" },
    ]);
  });
  it("revalida configurações mescladas sem alterar estado quando inválido", async () => {
    await settle(api().updateSecuritySettings({ sessionIdleMinutes: 120 }));
    await code(api().updateSecuritySettings({ sessionMaxHours: 1 }), "validation_failed");
    expect((await settle(api().getSecuritySettings())).sessionMaxHours).toBe(12);
  });
});

it("mantém contagem e razão social coerentes nas rotas de detalhe", async () => {
  const created = await settle(api().createUnit({ ...db.units[0]!, code: "COUNT-01", name: "Nova unidade" }));
  expect((await settle(api().getLegalEntity(created.legalEntityId))).unitCount).toBe(3);
  await settle(api().updateLegalEntity(created.legalEntityId, { corporateName: "Razão atualizada" }));
  expect((await settle(api().getUnit(created.id))).legalEntityName).toBe("Razão atualizada");
});
