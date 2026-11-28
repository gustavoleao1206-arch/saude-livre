// Massa FICTÍCIA da administração, SOMENTE para testes: o mock `@/mocks/admin/data` (Vitest) e a API
// fictícia dos E2E (`e2e/support/fake-api.ts`, uma massa por sessão). Nunca é importada pelo app.
import * as C from "@sl/contracts";
import { getMockSession, profilePermissions } from "@/mocks/session";

export const mockId = (group: number, index: number) =>
  `${group}0000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const timestamp = "2026-11-06T10:00:00Z";
export const requiresMfa = (permissions: C.PermissionCode[]) =>
  C.PERMISSION_CATALOG.some((p) => p.sensitive && permissions.includes(p.code));
function validCnpj(base: string) {
  for (let i = 0; i < 100; i++) {
    const candidate = base + String(i).padStart(2, "0");
    if (C.isValidCnpj(candidate)) return candidate;
  }
  throw new Error("Base fictícia inválida");
}
/** Massa inicial nova (cada chamada devolve cópias independentes). */
export function createAdminStore() {
  const session = getMockSession();
  const entities = C.LegalEntitySchema.array().parse([
    {
      id: mockId(3, 1),
      cnpj: validCnpj("112223330001"),
      corporateName: "Saúde Livre Alagoas · CNPJ demo 01",
      tradeName: "Saúde Livre Alagoas",
      status: "active",
      unitCount: 2,
      receita: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    {
      id: mockId(3, 2),
      cnpj: validCnpj("12ABC34501DE"),
      corporateName: "Saúde Livre Nordeste · CNPJ demo 02",
      tradeName: "Saúde Livre Nordeste",
      status: "active",
      unitCount: 3,
      receita: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  ]);
  const units = C.UnitSchema.array().parse(
    session.units.map((unit, index) => ({
      ...unit,
      status: "active",
      cnes: null,
      // Endereço fictício em uma unidade; as demais exercitam o estado vazio.
      address:
        index === 0
          ? {
              postalCode: "57073470",
              street: "Rua de Exemplo",
              number: "42",
              complement: "Sala 1",
              district: "Bairro Demo",
            }
          : { postalCode: null, street: null, number: null, complement: null, district: null },
      createdAt: timestamp,
      updatedAt: timestamp,
    })),
  );
  const definitions: Array<[string, C.RoleScope, C.PermissionCode[]]> = [
    ["Administrador da rede", "network", profilePermissions.admin],
    ["Gerente de unidade", "unit", profilePermissions.gerente],
    ["Financeiro", "unit", ["dashboard.view", "finance.read", "reports.read"]],
    ["Recepção", "unit", profilePermissions.recepcao],
    ["Caixa", "unit", ["dashboard.view", "sales.read"]],
    ["Aplicador (enfermagem)", "unit", profilePermissions.aplicador],
    ["Auditor", "network", profilePermissions.auditor],
  ];
  const roles = C.RoleSchema.array().parse(
    definitions.map(([name, scope, permissions], i) => ({
      id: mockId(4, i + 1),
      name,
      scope,
      permissions,
      description: "Papel predefinido da rede",
      isSystem: true,
      requiresMfa: requiresMfa(permissions),
      memberCount: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    })),
  );
  const names = [
    "Marina Exemplo",
    "Bruno Modelo",
    "Clara Teste",
    "Davi Exemplo",
    "Eva Modelo",
    "Felipe Teste",
    "Gabi Exemplo",
    "Helena Modelo",
    "Igor Teste",
    "Joana Exemplo",
    "Kaique Modelo",
    "Lara Teste",
    "Mauro Exemplo",
    "Nina Modelo",
    "Otávio Teste",
    "Paula Exemplo",
    "Raul Modelo",
    "Sara Teste",
    "Tiago Exemplo",
    "Ursula Modelo",
    "Vitor Teste",
    "Wanda Exemplo",
    "Xavier Modelo",
    "Yara Teste",
    "Zeca Exemplo",
  ];
  const users = C.UserSchema.array().parse(
    names.map((name, i) => {
      const role = roles[i < 7 ? i : 1 + (i % 6)]!;
      const unit = units[i === 1 ? 0 : i % units.length]!;
      return {
        id: mockId(1, i + 1),
        name,
        email: i === 0 ? "marina@example.test" : `pessoa${i + 1}@example.test`,
        status: i === 10 ? "disabled" : "active",
        mustChangePassword: i > 15,
        mfaEnrolled: i < 10,
        mfaRequired: role.requiresMfa,
        lockedUntil: i === 12 ? "2026-11-07T18:00:00Z" : null,
        lastLoginAt: i > 15 ? null : timestamp,
        createdAt: timestamp,
        updatedAt: timestamp,
        memberships: [
          {
            id: mockId(5, i + 1),
            roleId: role.id,
            roleName: role.name,
            roleScope: role.scope,
            unitId: role.scope === "network" ? null : unit.id,
            unitName: role.scope === "network" ? null : unit.name,
          },
        ],
      };
    }),
  );
  // `changes` no formato que a API grava (campos permitidos por ação em
  // apps/api/src/core/audit/masking.ts); as demais ações ficam sem detalhes.
  const sampleChanges: Partial<Record<C.AuditAction, Record<string, unknown>>> = {
    "auth.login_succeeded": { via: "password" },
    "auth.login_failed": { reason: "invalid_credentials", failedAttempts: 3 },
    "auth.account_locked": { lockedMinutes: 15 },
    "auth.mfa_verified": { method: "totp" },
    "auth.session_revoked": { scope: "others", sessionsRevoked: 2 },
    "me.active_unit_changed": { from: units[0]!.id, to: units[1]!.id },
    "user.updated": { before: { name: "Ana Exemplo" }, after: { name: "Ana Exemplo Souza" } },
    "role.updated": { before: {}, after: {}, permissionsAdded: ["reports.read"], permissionsRemoved: [] },
  };
  const events = C.AuditEventSchema.array().parse(
    Array.from({ length: 60 }, (_, i) => ({
      id: mockId(6, i + 1),
      occurredAt: new Date(Date.parse(timestamp) - i * 3600000).toISOString(),
      action: C.AUDIT_ACTIONS[i % C.AUDIT_ACTIONS.length],
      changes: sampleChanges[C.AUDIT_ACTIONS[i % C.AUDIT_ACTIONS.length]!] ?? null,
      outcome: i % 9 === 0 ? "denied" : i % 7 === 0 ? "failure" : "success",
      actor: { userId: users[i % 25]!.id, name: users[i % 25]!.name },
      unitId: units[i % 5]!.id,
      unitName: units[i % 5]!.name,
      entityType: "user",
      entityId: users[i % 25]!.id,
      entityLabel: users[i % 25]!.name,
      ipHint: "192.0.x.x",
      requestId: `demo-${i + 1}`,
    })),
  );
  return { entities, units, roles, users, events, settings: { ...C.DEFAULT_SECURITY_SETTINGS } };
}
export type AdminStore = ReturnType<typeof createAdminStore>;
/** Massa padrão dos testes de componente (o mock usa esta quando não recebe outra). */
export let adminStore: AdminStore = createAdminStore();
/** Isolamento dos testes: recomeça a massa padrão. */
export function resetAdminStore() {
  adminStore = createAdminStore();
}
