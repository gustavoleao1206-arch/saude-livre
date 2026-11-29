// Camada de dados REAL da administração (features/admin/data) contra um fetch simulado: rota,
// método, query, corpo, CSRF, X-Unit-Id, Idempotency-Key, validação da resposta e erros.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { createAdminData, idempotencyKey } from "@/features/admin/data";
import { problemFieldErrors, problemFromCode, ProblemError } from "@/lib/api/problem";
import { createAdminStore } from "@/mocks/admin/store";
import { getMockSession } from "@/mocks/session";

const fetchMock = vi.fn<typeof fetch>();
const session = getMockSession("admin");
const store = createAdminStore();
const api = () => createAdminData(session);
const requests = () => fetchMock.mock.calls.map(([input]) => input as Request);
const last = () => requests().at(-1)!;
const call = (request: Request) => {
  const url = new URL(request.url);
  return { method: request.method, path: url.pathname, query: Object.fromEntries(url.searchParams) };
};
const fail = (code: C.ProblemCode, extra: Parameters<typeof problemFromCode>[1] = {}) =>
  Response.json(problemFromCode(code, extra), {
    status: problemFromCode(code).status,
    headers: { "content-type": "application/problem+json" },
  });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("leituras", () => {
  it("listas por cursor: filtros pelo contrato (sem vazios), unidade da sessão e CSRF em toda requisição", async () => {
    const page = { items: store.users.slice(0, 2), nextCursor: "abc_DEF-1" };
    fetchMock.mockImplementation(async () => Response.json(page));
    await expect(
      api().listUsers({ q: "  ", status: "active", unitId: session.units[1]!.id, cursor: "abc_DEF-1", limit: 10 }),
    ).resolves.toEqual(page);
    expect(call(last())).toEqual({
      method: "GET",
      path: "/api/v1/users",
      query: { status: "active", unitId: session.units[1]!.id, cursor: "abc_DEF-1", limit: "10" },
    });
    expect(last().headers.get(C.UNIT_HEADER)).toBe(session.activeUnitId);
    expect(last().headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    expect(last().headers.get("idempotency-key")).toBeNull();

    // Sem filtros: só o limite padrão do contrato.
    fetchMock.mockResolvedValueOnce(Response.json({ items: store.units, nextCursor: null }));
    fetchMock.mockResolvedValueOnce(Response.json({ items: store.entities, nextCursor: null }));
    await api().listUnits();
    expect(call(last())).toEqual({ method: "GET", path: "/api/v1/units", query: { limit: "25" } });
    await api().listLegalEntities({ q: "Rede", status: "inactive" });
    expect(call(last()).query).toEqual({ q: "Rede", status: "inactive", limit: "25" });
  });

  it("auditoria envia ação, autor, entidade e período; lookups enviam unidade e busca", async () => {
    fetchMock.mockImplementation(async (input) => {
      const path = new URL((input as Request).url).pathname;
      if (path.endsWith("/audit-events")) return Response.json({ items: store.events.slice(0, 1), nextCursor: null });
      if (path.endsWith("/assignable-roles"))
        return Response.json({ items: [{ id: store.roles[3]!.id, name: "Recepção", scope: "unit" }] });
      return Response.json({ items: [{ id: store.users[0]!.id, name: store.users[0]!.name }] });
    });
    const filters = {
      action: "user.created",
      outcome: "success",
      actorUserId: session.user.id,
      entityType: "user",
      from: "2026-11-01T03:00:00.000Z",
      to: "2026-11-11T02:59:59.000Z",
    } as const;
    expect((await api().listAuditEvents(filters)).items).toHaveLength(1);
    expect(call(last())).toEqual({ method: "GET", path: "/api/v1/audit-events", query: { ...filters, limit: "25" } });
    expect((await api().assignableRoles({ unitId: session.units[0]!.id })).items[0]!.name).toBe("Recepção");
    expect(call(last())).toEqual({
      method: "GET",
      path: "/api/v1/lookups/assignable-roles",
      query: { unitId: session.units[0]!.id },
    });
    await api().assignableRoles();
    expect(call(last()).query).toEqual({});
    await api().userOptions({ q: "Marina", limit: 50 });
    expect(call(last())).toEqual({ method: "GET", path: "/api/v1/lookups/users", query: { q: "Marina", limit: "50" } });
  });

  it("papéis concedíveis em lote: uma chamada com rede e unidades, na ordem, validada pelo contrato", async () => {
    const role = { id: store.roles[3]!.id, name: "Recepção", scope: "unit" as const };
    fetchMock.mockImplementation(async (input) => {
      const unitIds = new URL((input as Request).url).searchParams.get("unitIds")!.split(",");
      return Response.json({
        items: unitIds.map((id) => ({ unitId: id === "network" ? null : id, roles: id === "network" ? [] : [role] })),
      });
    });
    const [first, second] = session.units;
    const batch = await api().assignableRolesByUnit([null, first!.id, second!.id, first!.id]);
    expect(batch.items).toEqual([
      { unitId: null, roles: [] },
      { unitId: first!.id, roles: [role] },
      { unitId: second!.id, roles: [role] },
    ]);
    expect(requests()).toHaveLength(1);
    expect(call(last())).toEqual({
      method: "GET",
      path: "/api/v1/lookups/assignable-roles/by-unit",
      query: { unitIds: `network,${first!.id},${second!.id}` },
    });
    expect(last().headers.get(C.UNIT_HEADER)).toBe(session.activeUnitId);

    // Sem entradas: nada é pedido. Acima do limite do contrato: uma chamada por bloco de 50.
    expect(await api().assignableRolesByUnit([])).toEqual({ items: [] });
    expect(requests()).toHaveLength(1);
    const many = Array.from(
      { length: C.ASSIGNABLE_ROLES_BATCH_MAX + 1 },
      (_, i) => `10000000-0000-4000-8000-${String(900 + i).padStart(12, "0")}`,
    );
    expect((await api().assignableRolesByUnit([null, ...many])).items.map((i) => i.unitId)).toEqual([null, ...many]);
    expect(requests()).toHaveLength(3);
    expect(
      requests()
        .slice(1)
        .map((r) => new URL(r.url).searchParams.get("unitIds")!.split(",").length),
    ).toEqual([C.ASSIGNABLE_ROLES_BATCH_MAX, 2]);

    // Entrada fora do formato: recusada pelo contrato, sem chamar a API.
    await expect(api().assignableRolesByUnit(["x"])).rejects.toMatchObject({ code: "validation_failed" });
    expect(requests()).toHaveLength(3);
  });

  it("detalhes e catálogos usam o id no caminho e validam a resposta", async () => {
    const user = store.users[3]!;
    fetchMock
      .mockResolvedValueOnce(Response.json(user))
      .mockResolvedValueOnce(Response.json({ items: user.memberships }))
      .mockResolvedValueOnce(Response.json({ items: store.roles }))
      .mockResolvedValueOnce(Response.json({ items: C.PERMISSION_CATALOG }))
      .mockResolvedValueOnce(Response.json(store.settings));
    await expect(api().getUser(user.id)).resolves.toEqual(user);
    await expect(api().getMemberships(user.id)).resolves.toEqual({ items: user.memberships });
    expect((await api().listRoles()).items).toHaveLength(store.roles.length);
    expect((await api().listPermissions()).items).toHaveLength(C.PERMISSION_CATALOG.length);
    await expect(api().getSecuritySettings()).resolves.toEqual(C.DEFAULT_SECURITY_SETTINGS);
    expect(requests().map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      `GET /api/v1/users/${user.id}`,
      `GET /api/v1/users/${user.id}/memberships`,
      "GET /api/v1/roles",
      "GET /api/v1/permissions",
      "GET /api/v1/settings/security",
    ]);
    expect(requests().every((r) => r.headers.get(C.UNIT_HEADER) === session.activeUnitId)).toBe(true);
  });

  it("id fora do formato UUID é 'não encontrado' sem chamar a API", async () => {
    await expect(api().getUser("../me")).rejects.toMatchObject({ code: "resource.not_found" });
    await expect(api().setUnitStatus("x", "inactive")).rejects.toMatchObject({ code: "resource.not_found" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("resposta fora do contrato vira internal_error", async () => {
    fetchMock.mockResolvedValue(Response.json({ items: [{ id: "x" }], nextCursor: null }));
    await expect(api().listUsers()).rejects.toMatchObject({ code: "internal_error" });
  });
});

describe("escritas", () => {
  it("criações: CSRF, corpo normalizado pelo contrato e uma Idempotency-Key nova a cada envio", async () => {
    const entity = store.entities[1]!;
    fetchMock.mockImplementation(async () => Response.json(entity, { status: 201 }));
    const input = { cnpj: C.formatCnpj(entity.cnpj).toLowerCase(), corporateName: `  ${entity.corporateName} ` };
    await expect(api().createLegalEntity(input)).resolves.toEqual(entity);
    await api().createLegalEntity(input);
    const [first, second] = requests();
    expect(call(first!)).toMatchObject({ method: "POST", path: "/api/v1/legal-entities" });
    expect(await first!.json()).toEqual({ cnpj: entity.cnpj, corporateName: entity.corporateName, tradeName: null });
    expect(first!.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    expect(first!.headers.get(C.UNIT_HEADER)).toBe(session.activeUnitId);
    const keys = [first!, second!].map((r) => r.headers.get("idempotency-key"));
    expect(keys.every((key) => uuid.test(key ?? ""))).toBe(true);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("usuário: criação devolve a senha provisória uma vez; nova senha provisória sem corpo e com chave", async () => {
    const user = store.users[5]!;
    const temporaryPassword = "Fixture-provisoria-123"; // gitleaks:allow (senha FICTÍCIA de teste)
    const credentials = { temporaryPassword, expiresAt: "2026-11-14T12:00:00.000Z" };
    fetchMock
      .mockResolvedValueOnce(Response.json({ user, credentials }, { status: 201 }))
      .mockResolvedValueOnce(Response.json(credentials));
    const created = await api().createUser({
      name: user.name,
      email: user.email.toUpperCase(),
      memberships: [{ roleId: store.roles[3]!.id, unitId: session.units[0]!.id }],
    });
    expect(created.credentials).toEqual(credentials);
    expect(await requests()[0]!.json()).toMatchObject({ email: user.email });
    expect(requests()[0]!.headers.get("idempotency-key")).toMatch(uuid);
    await expect(api().resetPassword(user.id)).resolves.toEqual(credentials);
    const reset = requests()[1]!;
    expect(call(reset)).toMatchObject({ method: "POST", path: `/api/v1/users/${user.id}/reset-password` });
    expect(reset.headers.get("idempotency-key")).toMatch(uuid);
    expect(reset.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    expect(await reset.text()).toBe("");
    // Nada da senha vai para a URL de nenhuma chamada.
    expect(requests().some((r) => r.url.includes(credentials.temporaryPassword))).toBe(false);
  });

  it("situação: ativar/desativar CNPJ, unidade e usuário usam as rotas de ação", async () => {
    const [entity, unit, user] = [store.entities[0]!, store.units[0]!, store.users[4]!];
    fetchMock.mockImplementation(async (input) => {
      const path = new URL((input as Request).url).pathname;
      return Response.json(path.includes("/legal-entities/") ? entity : path.includes("/units/") ? unit : user);
    });
    await api().setLegalEntityStatus(entity.id, "inactive");
    await api().setLegalEntityStatus(entity.id, "active");
    await api().refreshLegalEntityFromReceita(entity.id);
    await api().setUnitStatus(unit.id, "inactive");
    await api().setUnitStatus(unit.id, "active");
    await api().setUserStatus(user.id, "disabled");
    await api().setUserStatus(user.id, "active");
    await api().resetMfa(user.id);
    expect(requests().map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      `POST /api/v1/legal-entities/${entity.id}/deactivate`,
      `POST /api/v1/legal-entities/${entity.id}/reactivate`,
      `POST /api/v1/legal-entities/${entity.id}/receita-refresh`,
      `POST /api/v1/units/${unit.id}/deactivate`,
      `POST /api/v1/units/${unit.id}/reactivate`,
      `POST /api/v1/users/${user.id}/deactivate`,
      `POST /api/v1/users/${user.id}/reactivate`,
      `POST /api/v1/users/${user.id}/reset-mfa`,
    ]);
    expect(requests().every((r) => r.headers.get(C.CSRF_HEADER) === C.CSRF_HEADER_VALUE)).toBe(true);
    expect(requests().every((r) => r.headers.get("idempotency-key") === null)).toBe(true);
  });

  it("edições, vínculos, papéis e configurações: métodos, rotas e corpos do contrato", async () => {
    const [entity, unit, user, role] = [store.entities[0]!, store.units[0]!, store.users[4]!, store.roles[3]!];
    const memberships = { items: user.memberships };
    fetchMock
      .mockResolvedValueOnce(Response.json(entity))
      .mockResolvedValueOnce(Response.json(unit))
      .mockResolvedValueOnce(Response.json(user))
      .mockResolvedValueOnce(Response.json(memberships))
      .mockResolvedValueOnce(Response.json(role, { status: 201 }))
      .mockResolvedValueOnce(Response.json(role))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ ...store.settings, sessionIdleMinutes: 45 }));
    await api().updateLegalEntity(entity.id, { tradeName: "" });
    await api().updateUnit(unit.id, { code: "mcz-02" });
    await api().updateUser(user.id, { name: "Nome Novo" });
    await api().replaceMemberships(user.id, {
      memberships: [{ roleId: role.id, unitId: session.units[0]!.id }],
    });
    await api().createRole({ name: "Consulta", scope: "unit", permissions: ["dashboard.view"] });
    await api().updateRole(role.id, { permissions: ["dashboard.view"] });
    await expect(api().deleteRole(role.id)).resolves.toBeUndefined();
    await expect(api().updateSecuritySettings({ sessionIdleMinutes: 45 })).resolves.toMatchObject({
      sessionIdleMinutes: 45,
    });
    const sent = await Promise.all(
      requests().map(async (r) => [`${r.method} ${new URL(r.url).pathname}`, await r.text()] as const),
    );
    expect(sent).toEqual([
      [`PATCH /api/v1/legal-entities/${entity.id}`, JSON.stringify({ tradeName: null })],
      [`PATCH /api/v1/units/${unit.id}`, JSON.stringify({ code: "MCZ-02" })],
      [`PATCH /api/v1/users/${user.id}`, JSON.stringify({ name: "Nome Novo" })],
      [
        `PUT /api/v1/users/${user.id}/memberships`,
        JSON.stringify({ memberships: [{ roleId: role.id, unitId: session.units[0]!.id }] }),
      ],
      [
        "POST /api/v1/roles",
        JSON.stringify({ name: "Consulta", description: null, scope: "unit", permissions: ["dashboard.view"] }),
      ],
      [`PATCH /api/v1/roles/${role.id}`, JSON.stringify({ permissions: ["dashboard.view"] })],
      [`DELETE /api/v1/roles/${role.id}`, ""],
      ["PATCH /api/v1/settings/security", JSON.stringify({ sessionIdleMinutes: 45 })],
    ]);
    expect(requests()[4]!.headers.get("idempotency-key")).toMatch(uuid);
  });

  it("entrada inválida é recusada pelo contrato, com o erro no campo, sem chamar a API", async () => {
    const error = await api()
      .createUser({ name: "A", email: "sem-arroba", memberships: [] })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProblemError);
    expect((error as ProblemError).code).toBe("validation_failed");
    expect(problemFieldErrors(error).map((e) => e.path)).toEqual(
      expect.arrayContaining(["name", "email", "memberships"]),
    );
    await expect(
      api().listAuditEvents({ from: "2020-01-01T00:00:00Z", to: "2026-01-01T00:00:00Z" }),
    ).rejects.toMatchObject({
      code: "validation_failed",
      problem: { errors: [expect.objectContaining({ path: "to" })] },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("erros da API chegam como ProblemError do catálogo, com os campos de errors[]", async () => {
    fetchMock
      .mockResolvedValueOnce(fail("identity.email_duplicate"))
      .mockResolvedValueOnce(
        fail("validation_failed", { errors: [{ path: "memberships.0.unitId", message: "Selecione a unidade" }] }),
      )
      .mockResolvedValueOnce(fail("access.forbidden"))
      .mockResolvedValueOnce(fail("conflict.idempotency", { detail: "A senha provisória não é exibida de novo." }));
    const input = {
      name: "Pessoa Teste",
      email: "pessoa@example.test",
      memberships: [{ roleId: store.roles[3]!.id, unitId: session.units[0]!.id }],
    };
    const duplicate = await api()
      .createUser(input)
      .catch((e: unknown) => e);
    expect(problemFieldErrors(duplicate)).toEqual([
      { path: "email", message: C.problemCodeInfo("identity.email_duplicate").message },
    ]);
    const invalid = await api()
      .createUser(input)
      .catch((e: unknown) => e);
    expect(problemFieldErrors(invalid)).toEqual([{ path: "memberships.0.unitId", message: "Selecione a unidade" }]);
    await expect(api().listRoles()).rejects.toMatchObject({ code: "access.forbidden", status: 403 });
    await expect(api().resetPassword(store.users[4]!.id)).rejects.toMatchObject({
      code: "conflict.idempotency",
      message: "A senha provisória não é exibida de novo.",
    });
  });
});

it("Idempotency-Key é um UUID v4 também fora de contexto seguro (sem crypto.randomUUID)", () => {
  expect(idempotencyKey()).toMatch(uuid);
  const hadOwn = Object.prototype.hasOwnProperty.call(crypto, "randomUUID");
  expect(hadOwn).toBe(false);
  // Propriedade própria esconde o método do protótipo, como num contexto não seguro.
  Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
  try {
    const keys = new Set(Array.from({ length: 50 }, () => idempotencyKey()));
    expect(keys.size).toBe(50);
    expect([...keys].every((key) => uuid.test(key))).toBe(true);
  } finally {
    delete (crypto as { randomUUID?: unknown }).randomUUID;
  }
  expect(typeof crypto.randomUUID).toBe("function");
});
