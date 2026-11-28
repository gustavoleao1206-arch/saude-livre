// Fachada FICTÍCIA da administração, SOMENTE para testes. Tem os mesmos nomes e assinaturas de
// `@/features/admin/data` (que chama a API real) e é usada:
// - nos testes de componente (Vitest), diretamente ou por `vi.mock("@/features/admin/data", ...)`;
// - pela API fictícia HTTP dos E2E (`e2e/support/fake-api.ts`), com uma massa por sessão.
// Nunca é importada pelo app. Regras e massa descritas em README.md (mesma pasta).
import * as C from "@sl/contracts";
import { getPatientStore } from "@/mocks/patients/store";
import { z } from "zod";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { adminStore, requiresMfa, type AdminStore } from "@/mocks/admin/store";

const fail = (code: C.ProblemCode): never => {
  throw new ProblemError(problemFromCode(code));
};
function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new ProblemError(
      problemFromCode("validation_failed", {
        errors: result.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      }),
    );
  return result.data;
}
const find = <T extends { id: string }>(items: T[], id: string): T =>
  items.find((item) => item.id === id) ?? fail("resource.not_found");
const now = () => new Date().toISOString();
const matches = (q: string | undefined, ...values: string[]) =>
  !q || values.join(" ").toLocaleLowerCase("pt-BR").includes(q.toLocaleLowerCase("pt-BR"));
function page<T extends { id: string }>(items: T[], query: C.CursorQuery) {
  const start = query.cursor ? items.findIndex((item) => btoa(item.id).replace(/=/g, "") === query.cursor) + 1 : 0;
  if (query.cursor && start === 0) fail("validation_failed");
  const batch = items.slice(start, start + (query.limit ?? 10));
  return {
    items: batch,
    nextCursor:
      start + batch.length < items.length && batch.length ? btoa(batch[batch.length - 1]!.id).replace(/=/g, "") : null,
  };
}
function credentials(): C.TemporaryPassword {
  return C.TemporaryPasswordSchema.parse({
    temporaryPassword: `Demo-${crypto.randomUUID().slice(0, 18)}`,
    expiresAt: new Date(Date.now() + 72 * 3600000).toISOString(),
  });
}
export interface AdminMockOptions {
  /** Massa usada (padrão: a massa compartilhada dos testes de componente, `adminStore`). */
  readonly store?: AdminStore;
  /** Latência simulada de cada chamada (padrão: 250 ms). */
  readonly latencyMs?: number;
}
/** Mesma fachada de `@/features/admin/data`, sobre a massa em memória. */
export function createAdminData(session: C.SessionContext, options: AdminMockOptions = {}) {
  const db = options.store ?? adminStore;
  const latencyMs = options.latencyMs ?? 250;
  const permissions = (user: C.User, unitId: string | null): C.PermissionCode[] => [
    ...new Set(
      user.memberships
        .filter((m) => m.unitId === null || (unitId !== null && m.unitId === unitId))
        .flatMap((m) =>
          find(db.roles, m.roleId).permissions.filter((p) => m.unitId === null || !C.isNetworkOnlyPermission(p)),
        ),
    ),
  ];
  const isAdmin = (user: C.User) =>
    user.status === "active" &&
    ["admin.users.manage", "admin.roles.manage"].every((p) => permissions(user, null).includes(p as C.PermissionCode));
  function preserveAdmin(user: C.User) {
    if (isAdmin(user) && db.users.filter(isAdmin).length === 1) fail("access.last_admin");
  }
  const actor = () => find(db.users, session.user.id);
  const networkManager = () => permissions(actor(), null).includes("admin.users.manage");
  const managedUnits = () =>
    db.units.filter((u) => permissions(actor(), u.id).includes("admin.users.manage")).map((u) => u.id);
  const visible = (user: C.User) =>
    networkManager() || user.memberships.some((m) => m.unitId && managedUnits().includes(m.unitId));
  /** Papéis concedíveis numa unidade gerenciada (ou na rede, `null`), contidos nas permissões do operador. */
  const grantableRoles = (unitId: string | null): C.Role[] => {
    const allowed = unitId ? managedUnits().includes(unitId) : networkManager();
    if (!allowed) return [];
    return db.roles.filter(
      (r) =>
        r.scope === (unitId ? "unit" : "network") &&
        r.permissions.every((p) => permissions(actor(), unitId).includes(p)),
    );
  };
  const readUser = (id: string) => {
    const user = find(db.users, id);
    return visible(user) ? user : fail("resource.not_found");
  };
  function manage(user: C.User) {
    if (user.id === actor().id) fail("access.cannot_manage_target");
    for (const membership of user.memberships) {
      if (membership.unitId === null && !networkManager()) fail("access.cannot_manage_target");
      if (membership.unitId && !managedUnits().includes(membership.unitId)) fail("access.cannot_manage_target");
      if (!permissions(user, membership.unitId).every((p) => permissions(actor(), membership.unitId).includes(p)))
        fail("access.cannot_manage_target");
    }
  }
  function memberships(inputs: C.MembershipInput[]): C.Membership[] {
    return inputs.map((input, index) => {
      const role = find(db.roles, input.roleId);
      if ((role.scope === "network") !== (input.unitId === null))
        throw new ProblemError(
          problemFromCode("validation_failed", {
            errors: [
              {
                path: `memberships.${index}.unitId`,
                message: role.scope === "network" ? "Papel de rede vale para todas as unidades" : "Selecione a unidade",
              },
            ],
          }),
        );
      if (input.unitId === null ? !networkManager() : !managedUnits().includes(input.unitId))
        fail("access.cannot_grant_permission");
      if (!role.permissions.every((p) => permissions(actor(), input.unitId).includes(p)))
        fail("access.cannot_grant_permission");
      const unit = input.unitId ? find(db.units, input.unitId) : null;
      if (unit?.status === "inactive") fail("access.unit_not_allowed");
      return {
        id: crypto.randomUUID(),
        roleId: role.id,
        roleName: role.name,
        roleScope: role.scope,
        unitId: input.unitId,
        unitName: unit?.name ?? null,
      };
    });
  }
  function audit(action: C.AuditAction, entityType: C.AuditEntityType, id: string, label: string) {
    db.events.unshift(
      C.AuditEventSchema.parse({
        id: crypto.randomUUID(),
        occurredAt: now(),
        action,
        outcome: "success",
        actor: { userId: actor().id, name: actor().name },
        unitId: null,
        unitName: null,
        entityType,
        entityId: id,
        entityLabel: label,
        ipHint: "192.0.x.x",
        requestId: crypto.randomUUID(),
        changes: null,
      }),
    );
  }
  async function run<T>(permission: C.PermissionCode | C.PermissionCode[], work: () => T): Promise<T> {
    await new Promise((resolve) => setTimeout(resolve, latencyMs));
    const required = Array.isArray(permission) ? permission : [permission];
    if (
      !required.some(
        (p) =>
          session.permissions.includes(p) &&
          permissions(actor(), C.isNetworkOnlyPermission(p) ? null : session.activeUnitId).includes(p),
      )
    )
      fail("access.forbidden");
    return structuredClone(work());
  }
  function roleView(role: C.Role): C.Role {
    return C.RoleSchema.parse({
      ...role,
      memberCount: db.users.filter((u) => u.memberships.some((m) => m.roleId === role.id)).length,
    });
  }
  function userView(user: C.User): C.User {
    return C.UserSchema.parse({
      ...user,
      mfaRequired: user.memberships.some((m) => find(db.roles, m.roleId).requiresMfa),
      memberships: user.memberships.map((m) => ({
        ...m,
        roleName: find(db.roles, m.roleId).name,
        unitName: m.unitId ? find(db.units, m.unitId).name : null,
      })),
    });
  }
  function syncControllers() {
    getPatientStore(session.tenant.id).controllers = db.entities
      .filter((e) => e.status === "active")
      .map(({ cnpj, corporateName }) => ({ cnpj, corporateName }));
  }
  const api = {
    listLegalEntities: async (query: C.LegalEntityListQuery = {}): Promise<C.LegalEntityPage> =>
      run("admin.units.manage", () => {
        const q = parse(C.LegalEntityListQuerySchema, query);
        return C.LegalEntityPageSchema.parse(
          page(
            db.entities
              .filter(
                (e) => (!q.status || e.status === q.status) && matches(q.q, e.corporateName, e.tradeName ?? "", e.cnpj),
              )
              .map((e) => ({ ...e, unitCount: db.units.filter((u) => u.legalEntityId === e.id).length })),
            q,
          ),
        );
      }),
    getLegalEntity: async (id: string): Promise<C.LegalEntity> =>
      run("admin.units.manage", () => C.LegalEntitySchema.parse(find(db.entities, id))),
    createLegalEntity: async (input: C.CreateLegalEntityRequest): Promise<C.LegalEntity> =>
      run("admin.units.manage", () => {
        const data = parse(C.CreateLegalEntityRequestSchema, input);
        if (db.entities.some((e) => e.cnpj === data.cnpj)) fail("organization.cnpj_duplicate");
        const entity = C.LegalEntitySchema.parse({
          ...data,
          id: crypto.randomUUID(),
          status: "active",
          unitCount: 0,
          receita: null,
          createdAt: now(),
          updatedAt: now(),
        });
        db.entities.push(entity);
        syncControllers();
        audit("legal_entity.created", "legal_entity", entity.id, entity.corporateName);
        return entity;
      }),
    updateLegalEntity: async (id: string, input: C.UpdateLegalEntityRequest): Promise<C.LegalEntity> =>
      run("admin.units.manage", () => {
        const entity = find(db.entities, id);
        Object.assign(entity, parse(C.UpdateLegalEntityRequestSchema, input), { updatedAt: now() });
        for (const unit of db.units) if (unit.legalEntityId === id) unit.legalEntityName = entity.corporateName;
        syncControllers();
        audit("legal_entity.updated", "legal_entity", id, entity.corporateName);
        return C.LegalEntitySchema.parse(entity);
      }),
    refreshLegalEntityFromReceita: async (id: string): Promise<C.LegalEntity> =>
      run("admin.units.manage", () => {
        if (!session.networkPermissions.includes("admin.units.manage")) fail("access.forbidden");
        const entity = find(db.entities, id);
        if (entity.cnpj.startsWith("99")) fail("legal_entity.receita_unavailable");
        if (entity.cnpj.startsWith("00")) fail("legal_entity.receita_not_found");
        const tail = entity.cnpj.slice(8, 12);
        const checkedAt = now();
        const receita = C.LegalEntityReceitaSchema.parse({
          address: {
            street: "RUA SIMULADA",
            number: String(Number(entity.cnpj.slice(9, 12)) || 1),
            complement: null,
            district: "CENTRO SIMULADO",
            postalCode: "57000000",
            city: "MACEIO",
            uf: "AL",
          },
          corporateName: `EMPRESA SIMULADA ${tail} LTDA`,
          tradeName: `SIMULADA ${tail}`,
          mainCnae: { code: "8630506", description: "Serviços de vacinação e imunização humana" },
          secondaryCnaes: [
            {
              code: "4771701",
              description: "Comércio varejista de produtos farmacêuticos, sem manipulação de fórmulas",
            },
          ],
          status: "ATIVA",
          statusDate: "2020-01-02",
          openedOn: "2020-01-02",
          legalNature: "Sociedade Empresária Limitada",
          size: "MICRO EMPRESA",
          checkedAt,
          source: "simulated",
        });
        const fields = Object.keys(receita).filter(
          (key) =>
            JSON.stringify(entity.receita?.[key as keyof C.LegalEntityReceita]) !==
            JSON.stringify(receita[key as keyof C.LegalEntityReceita]),
        );
        entity.receita = receita;
        entity.updatedAt = checkedAt;
        audit("legal_entity.receita_refreshed", "legal_entity", id, entity.corporateName);
        db.events[0]!.changes = { source: receita.source, status: receita.status, fields };
        return C.LegalEntitySchema.parse(entity);
      }),
    setLegalEntityStatus: async (id: string, status: C.ActiveStatus): Promise<C.LegalEntity> =>
      run("admin.units.manage", () => {
        const entity = find(db.entities, id);
        entity.status = status;
        entity.updatedAt = now();
        syncControllers();
        audit(
          status === "active" ? "legal_entity.reactivated" : "legal_entity.deactivated",
          "legal_entity",
          id,
          entity.corporateName,
        );
        return C.LegalEntitySchema.parse(entity);
      }),
    listUnits: async (query: C.UnitListQuery = {}): Promise<C.UnitPage> =>
      run("admin.units.manage", () => {
        const q = parse(C.UnitListQuerySchema, query);
        return C.UnitPageSchema.parse(
          page(
            db.units
              .filter(
                (u) =>
                  (!q.status || u.status === q.status) &&
                  (!q.legalEntityId || u.legalEntityId === q.legalEntityId) &&
                  matches(q.q, u.name, u.code, u.city),
              )
              .map((u) => ({ ...u, legalEntityName: find(db.entities, u.legalEntityId).corporateName })),
            q,
          ),
        );
      }),
    getUnit: async (id: string): Promise<C.Unit> =>
      run("admin.units.manage", () => C.UnitSchema.parse(find(db.units, id))),
    createUnit: async (input: C.CreateUnitRequest): Promise<C.Unit> =>
      run("admin.units.manage", () => {
        const data = parse(C.CreateUnitRequestSchema, input);
        const entity = find(db.entities, data.legalEntityId);
        if (entity.status !== "active") fail("organization.legal_entity_inactive");
        if (db.units.some((u) => u.code === data.code)) fail("organization.unit_code_duplicate");
        const { postalCode, street, number, complement, district, ...rest } = data;
        const unit = C.UnitSchema.parse({
          ...rest,
          // (0.21.0) Os campos do endereço chegam planos e saem em `address`, como na API.
          address: { postalCode, street, number, complement, district },
          id: crypto.randomUUID(),
          legalEntityName: entity.corporateName,
          status: "active",
          createdAt: now(),
          updatedAt: now(),
        });
        db.units.push(unit);
        entity.unitCount = db.units.filter((item) => item.legalEntityId === entity.id).length;
        audit("unit.created", "unit", unit.id, unit.name);
        return unit;
      }),
    updateUnit: async (id: string, input: C.UpdateUnitRequest): Promise<C.Unit> =>
      run("admin.units.manage", () => {
        const unit = find(db.units, id);
        const data = parse(C.UpdateUnitRequestSchema, input);
        if (find(db.entities, unit.legalEntityId).status !== "active") fail("organization.legal_entity_inactive");
        if (db.units.some((u) => u.id !== id && u.code === data.code)) fail("organization.unit_code_duplicate");
        const { postalCode, street, number, complement, district, ...rest } = data;
        const address = Object.fromEntries(
          Object.entries({ postalCode, street, number, complement, district }).filter(([, v]) => v !== undefined),
        );
        Object.assign(unit, rest, { address: { ...unit.address, ...address }, updatedAt: now() });
        audit("unit.updated", "unit", id, unit.name);
        return C.UnitSchema.parse(unit);
      }),
    setUnitStatus: async (id: string, status: C.ActiveStatus): Promise<C.Unit> =>
      run("admin.units.manage", () => {
        const unit = find(db.units, id);
        if (status === "active" && find(db.entities, unit.legalEntityId).status !== "active")
          fail("organization.legal_entity_inactive");
        unit.status = status;
        unit.updatedAt = now();
        audit(status === "active" ? "unit.reactivated" : "unit.deactivated", "unit", id, unit.name);
        return C.UnitSchema.parse(unit);
      }),
    listUsers: async (query: C.UserListQuery = {}): Promise<C.UserPage> =>
      run("admin.users.manage", () => {
        const q = parse(C.UserListQuerySchema, query);
        return C.UserPageSchema.parse(
          page(
            db.users
              .filter(
                (u) =>
                  visible(u) &&
                  (!q.status || u.status === q.status) &&
                  matches(q.q, u.name, u.email) &&
                  (!q.unitId || u.memberships.some((m) => !m.unitId || m.unitId === q.unitId)) &&
                  (!q.roleId || u.memberships.some((m) => m.roleId === q.roleId)),
              )
              .map(userView),
            q,
          ),
        );
      }),
    getUser: async (id: string): Promise<C.User> => run("admin.users.manage", () => userView(readUser(id))),
    createUser: async (input: C.CreateUserRequest): Promise<C.CreateUserResponse> =>
      run("admin.users.manage", () => {
        const data = parse(C.CreateUserRequestSchema, input);
        if (db.users.some((u) => u.email === data.email)) fail("identity.email_duplicate");
        const links = memberships(data.memberships);
        const user = C.UserSchema.parse({
          ...data,
          id: crypto.randomUUID(),
          memberships: links,
          status: "active",
          mustChangePassword: true,
          mfaEnrolled: false,
          mfaRequired: links.some((m) => find(db.roles, m.roleId).requiresMfa),
          lockedUntil: null,
          lastLoginAt: null,
          createdAt: now(),
          updatedAt: now(),
        });
        db.users.push(user);
        audit("user.created", "user", user.id, user.name);
        return C.CreateUserResponseSchema.parse({ user, credentials: credentials() });
      }),
    updateUser: async (id: string, input: C.UpdateUserRequest): Promise<C.User> =>
      run("admin.users.manage", () => {
        const user = readUser(id);
        manage(user);
        const data = parse(C.UpdateUserRequestSchema, input);
        if (db.users.some((u) => u.id !== id && u.email === data.email)) fail("identity.email_duplicate");
        const emailChanged = data.email && data.email !== user.email;
        Object.assign(user, data, { updatedAt: now() });
        audit(emailChanged ? "user.email_changed" : "user.updated", "user", id, user.name);
        return userView(user);
      }),
    resetPassword: async (id: string): Promise<C.TemporaryPassword> =>
      run("admin.users.manage", () => {
        const user = readUser(id);
        manage(user);
        user.mustChangePassword = true;
        user.updatedAt = now();
        audit("user.password_reset_by_admin", "user", id, user.name);
        return credentials();
      }),
    resetMfa: async (id: string): Promise<C.User> =>
      run("admin.users.manage", () => {
        const user = readUser(id);
        preserveAdmin(user);
        manage(user);
        user.mfaEnrolled = false;
        user.updatedAt = now();
        audit("user.mfa_reset", "user", id, user.name);
        return userView(user);
      }),
    setUserStatus: async (id: string, status: C.UserStatus): Promise<C.User> =>
      run("admin.users.manage", () => {
        const user = readUser(id);
        if (status === "disabled") preserveAdmin(user);
        manage(user);
        user.status = status;
        user.updatedAt = now();
        audit(status === "active" ? "user.reactivated" : "user.deactivated", "user", id, user.name);
        return userView(user);
      }),
    getMemberships: async (id: string): Promise<C.MembershipList> =>
      run("admin.users.manage", () => C.MembershipListSchema.parse({ items: userView(readUser(id)).memberships })),
    replaceMemberships: async (id: string, input: C.ReplaceMembershipsRequest): Promise<C.MembershipList> =>
      run("admin.users.manage", () => {
        const user = readUser(id);
        if (id === actor().id) fail("access.cannot_edit_own_memberships");
        manage(user);
        const links = memberships(parse(C.ReplaceMembershipsRequestSchema, input).memberships);
        if (!isAdmin({ ...user, memberships: links })) preserveAdmin(user);
        user.memberships = links;
        user.updatedAt = now();
        audit("user.memberships_replaced", "membership", id, user.name);
        return C.MembershipListSchema.parse({ items: links });
      }),
    listRoles: async (): Promise<C.RoleList> =>
      run("admin.roles.manage", () => C.RoleListSchema.parse({ items: db.roles.map(roleView) })),
    getRole: async (id: string): Promise<C.Role> => run("admin.roles.manage", () => roleView(find(db.roles, id))),
    createRole: async (input: C.CreateRoleRequest): Promise<C.Role> =>
      run("admin.roles.manage", () => {
        if (input.scope === "unit" && input.permissions.some(C.isNetworkOnlyPermission))
          fail("access.network_only_permission");
        const data = parse(C.CreateRoleRequestSchema, input);
        if (db.roles.some((r) => r.name.toLocaleLowerCase() === data.name.toLocaleLowerCase()))
          fail("role.name_duplicate");
        if (
          !data.permissions.every((p) =>
            permissions(actor(), data.scope === "network" ? null : session.activeUnitId).includes(p),
          )
        )
          fail("access.cannot_grant_permission");
        const role = C.RoleSchema.parse({
          ...data,
          id: crypto.randomUUID(),
          isSystem: false,
          requiresMfa: requiresMfa(data.permissions),
          memberCount: 0,
          createdAt: now(),
          updatedAt: now(),
        });
        db.roles.push(role);
        audit("role.created", "role", role.id, role.name);
        return role;
      }),
    updateRole: async (id: string, input: C.UpdateRoleRequest): Promise<C.Role> =>
      run("admin.roles.manage", () => {
        const role = find(db.roles, id);
        const data = parse(C.UpdateRoleRequestSchema, input);
        if (role.isSystem && (data.name !== undefined || data.description !== undefined)) fail("role.system_immutable");
        if (role.scope === "unit" && data.permissions?.some(C.isNetworkOnlyPermission))
          fail("access.network_only_permission");
        if (
          data.name &&
          db.roles.some((r) => r.id !== id && r.name.toLocaleLowerCase() === data.name!.toLocaleLowerCase())
        )
          fail("role.name_duplicate");
        if (
          data.permissions &&
          !data.permissions.every((p) =>
            permissions(actor(), role.scope === "network" ? null : session.activeUnitId).includes(p),
          )
        )
          fail("access.cannot_grant_permission");
        const previous = role.permissions;
        const hadAdmin = db.users.some(isAdmin);
        role.permissions = data.permissions ?? previous;
        if (hadAdmin && !db.users.some(isAdmin)) {
          role.permissions = previous;
          fail("access.last_admin");
        }
        Object.assign(role, data, { requiresMfa: requiresMfa(role.permissions), updatedAt: now() });
        audit("role.updated", "role", id, role.name);
        return roleView(role);
      }),
    deleteRole: async (id: string): Promise<void> =>
      run("admin.roles.manage", () => {
        const role = find(db.roles, id);
        if (role.isSystem) fail("role.system_immutable");
        if (roleView(role).memberCount) fail("role.in_use");
        db.roles.splice(db.roles.indexOf(role), 1);
        audit("role.deleted", "role", id, role.name);
      }),
    listPermissions: async (): Promise<C.PermissionList> =>
      run("admin.roles.manage", () => C.PermissionListSchema.parse({ items: C.PERMISSION_CATALOG })),
    assignableRoles: async (query: C.AssignableRolesQuery = {}): Promise<C.RoleOptionList> =>
      run("admin.users.manage", () => {
        const q = parse(C.AssignableRolesQuerySchema, query);
        return C.RoleOptionListSchema.parse({ items: grantableRoles(q.unitId ?? null) });
      }),
    /** Lote (`null` = rede), na ordem pedida, com a regra de `assignableRoles` em cada entrada. */
    assignableRolesByUnit: async (unitIds: readonly (string | null)[]): Promise<C.AssignableRolesByUnit> =>
      run("admin.users.manage", () => {
        const entries = [...new Set(unitIds)];
        parse(C.AssignableRolesByUnitQuerySchema, {
          unitIds: entries.map((id) => id ?? C.ASSIGNABLE_ROLES_NETWORK).join(","),
        });
        return C.AssignableRolesByUnitSchema.parse({
          items: entries.map((unitId) => ({ unitId, roles: grantableRoles(unitId) })),
        });
      }),
    userOptions: async (query: C.UserOptionsQuery = {}): Promise<C.UserOptionList> =>
      run(["admin.users.manage", "admin.audit.read"], () => {
        const q = parse(C.UserOptionsQuerySchema, query);
        return C.UserOptionListSchema.parse({
          items: db.users
            .filter(
              (u) => (session.permissions.includes("admin.audit.read") || visible(u)) && matches(q.q, u.name, u.email),
            )
            .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"))
            .slice(0, q.limit),
        });
      }),
    listAuditEvents: async (query: C.AuditEventListQuery = {}): Promise<C.AuditEventPage> =>
      run("admin.audit.read", () => {
        const q = parse(C.AuditEventListQuerySchema, { ...query, ...(query.from && !query.to ? { to: now() } : {}) });
        return C.AuditEventPageSchema.parse(
          page(
            db.events
              .filter(
                (e) =>
                  (!q.action || e.action === q.action) &&
                  (!q.outcome || e.outcome === q.outcome) &&
                  (!q.actorUserId || e.actor?.userId === q.actorUserId) &&
                  (!q.unitId || e.unitId === q.unitId) &&
                  (!q.entityType || e.entityType === q.entityType) &&
                  (!q.entityId || e.entityId === q.entityId) &&
                  (!q.from || Date.parse(e.occurredAt) >= Date.parse(q.from)) &&
                  (!q.to || Date.parse(e.occurredAt) <= Date.parse(q.to)),
              )
              .map((e) => {
                if (e.entityType !== "patient") return e;
                const p =
                  q.entityId && session.permissions.includes("patients.read")
                    ? getPatientStore(session.tenant.id).people.find((p) => p.id === e.entityId)
                    : undefined;
                return { ...e, entityLabel: p ? p.socialName || p.fullName : "Paciente" };
              })
              .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)),
            q,
          ),
        );
      }),
    getSecuritySettings: async (): Promise<C.SecuritySettings> =>
      run("admin.settings.manage", () => C.SecuritySettingsSchema.parse(db.settings)),
    updateSecuritySettings: async (input: C.UpdateSecuritySettingsRequest): Promise<C.SecuritySettings> =>
      run("admin.settings.manage", () => {
        db.settings = parse(C.SecuritySettingsSchema, {
          ...db.settings,
          ...parse(C.UpdateSecuritySettingsRequestSchema, input),
        });
        audit("settings.security_updated", "settings", session.tenant.id, "Segurança da rede");
        return db.settings;
      }),
  };
  return api;
}
export type AdminData = ReturnType<typeof createAdminData>;
