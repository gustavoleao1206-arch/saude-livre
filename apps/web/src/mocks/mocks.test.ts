import { describe, it, expect } from "vitest";
import { SessionContextSchema, NotificationItemSchema } from "@sl/contracts";
import { getMockSession, getMockProfile, mockNotifications, type MockProfile } from "./session";
import { appointments, AppointmentSchema, stockAlerts, StockAlertSchema, sales, SalesPointSchema } from "./dashboard";
import { navigation, visibleNavigation } from "@/config/navigation";
describe("Mocks e permissões", () => {
  it.each<MockProfile>(["admin", "recepcao", "aplicador", "gerente", "auditor", "financeiro", "caixa"])(
    "valida sessão %s com contrato real",
    (profile) => {
      const session = SessionContextSchema.parse(getMockSession(profile));
      expect(session.units.some((unit) => unit.id === session.activeUnitId)).toBe(true);
      if (profile === "gerente") {
        expect(session.units).toHaveLength(1);
        return;
      }
      expect(new Set(session.units.map((unit) => unit.legalEntityId)).size).toBe(2);
      for (const entity of new Set(session.units.map((unit) => unit.legalEntityId)))
        expect(session.units.filter((unit) => unit.legalEntityId === entity).length).toBeGreaterThanOrEqual(2);
    },
  );
  it("valida notificações e dados demonstrativos", () => {
    expect(NotificationItemSchema.array().parse(mockNotifications)).toHaveLength(3);
    expect(AppointmentSchema.array().parse(appointments)).toHaveLength(12);
    expect(StockAlertSchema.array().parse(stockAlerts)).toHaveLength(3);
    expect(SalesPointSchema.array().parse(sales)).toHaveLength(30);
  });
  it("filtra os três perfis sem alterar contratos", () => {
    expect(visibleNavigation(getMockSession("admin").permissions).flatMap((group) => group.items)).toHaveLength(
      navigation.flatMap((group) => group.items).length,
    );
    expect(
      visibleNavigation(getMockSession("recepcao").permissions).flatMap((group) => group.items.map((item) => item.id)),
    ).toEqual(["dashboard", "patients", "appointments", "sales", "packages", "crm"]);
    expect(
      visibleNavigation(getMockSession("aplicador").permissions).flatMap((group) => group.items.map((item) => item.id)),
    ).toEqual(["dashboard", "appointments", "applications", "application-sends", "packages", "catalog", "stock"]);
  });
  it("ignora o perfil de URL em produção e valores desconhecidos", () => {
    expect(getMockProfile("recepcao", true)).toBe("admin");
    expect(getMockProfile("aplicador", false)).toBe("aplicador");
    expect(getMockProfile("desconhecido", false)).toBe("admin");
  });
});

it("limita menus e perfis de gerente e auditor", () => {
  const ids = (profile: MockProfile) =>
    visibleNavigation(getMockSession(profile).permissions).flatMap((group) => group.items.map((item) => item.id));
  expect(ids("gerente")).toContain("users");
  expect(ids("gerente")).not.toContain("roles");
  expect(ids("gerente")).not.toContain("audit");
  expect(ids("auditor")).toContain("audit");
  expect(ids("auditor")).not.toContain("users");
  expect(getMockProfile("gerente", false)).toBe("gerente");
  expect(getMockProfile("auditor", false)).toBe("auditor");
  expect(getMockProfile("auditor", true)).toBe("admin");
});

it("aplica a matriz M02 nos perfis e restringe novo paciente à escrita", async () => {
  const { quickActions } = await import("@/config/navigation");
  for (const profile of ["admin", "recepcao", "gerente"] as const) {
    expect(getMockSession(profile).permissions).toEqual(
      expect.arrayContaining(["patients.read", "patients.write", "patients.identifiers.reveal"]),
    );
  }
  expect(getMockSession("auditor").permissions.filter((p) => p.startsWith("patients."))).toEqual(["patients.read"]);
  expect(getMockSession("aplicador").permissions.filter((p) => p.startsWith("patients."))).toEqual([]);
  expect(quickActions.find((a) => a.id === "new-patient")?.permission).toBe("patients.write");
});

it("distribui permissões de suprimentos conforme a matriz M03/M04", () => {
  const finance = getMockSession("financeiro");
  expect(finance.networkPermissions).toEqual(
    expect.arrayContaining(["stock.read", "suppliers.read", "suppliers.manage", "purchases.read", "purchases.approve"]),
  );
  expect(finance.permissions).not.toContain("purchases.write");
  expect(getMockProfile("financeiro", false)).toBe("financeiro");
  const manager = getMockSession("gerente");
  expect(manager.networkPermissions).toEqual([]);
  expect(manager.permissions).toEqual(
    expect.arrayContaining([
      "stock.receive",
      "stock.quality.release",
      "stock.adjust",
      "purchases.write",
      "purchases.approve",
    ]),
  );
  for (const code of ["stock.catalog.manage", "stock.recall.manage", "suppliers.manage"])
    expect(manager.permissions).not.toContain(code);
  const nurse = getMockSession("aplicador");
  expect(nurse.networkPermissions).toEqual([]);
  expect(nurse.permissions).toEqual(
    expect.arrayContaining([
      "stock.read",
      "stock.receive",
      "stock.loss",
      "stock.block",
      "stock.count",
      "stock.temperature.record",
    ]),
  );
  expect(nurse.permissions).not.toContain("purchases.read");
});

// (0.49.0, ADR-0044) Como os papéis do sistema: a fila (`attend`) para os três; o encaixe extraordinário só o Gerente.
it.each([
  [
    "gerente",
    [
      "appointments.attend",
      "appointments.fit_in_extra",
      "appointments.manage",
      "appointments.read",
      "appointments.settings",
    ],
  ],
  ["recepcao", ["appointments.attend", "appointments.manage", "appointments.read"]],
  ["aplicador", ["appointments.attend", "appointments.read"]],
] as const)("espelha as permissões da agenda do perfil %s", (profile, expected) => {
  const session = getMockSession(profile);
  expect(session.permissions.filter((code) => code.startsWith("appointments.")).sort()).toEqual(expected);
  expect(session.networkPermissions).toEqual([]);
  if (profile === "recepcao") expect(session.permissions).not.toContain("applications.read");
});

it("mostra Importar planilhas apenas nos perfis com admin.data.import", () => {
  for (const profile of ["admin", "recepcao", "aplicador", "gerente", "auditor", "financeiro", "caixa"] as const) {
    const session = getMockSession(profile);
    const imports = visibleNavigation(session.permissions)
      .flatMap((group) => group.items)
      .find((item) => item.id === "imports");
    expect(!!imports).toBe(session.networkPermissions.includes("admin.data.import"));
    if (imports) expect(imports.href).toBe("/importar-planilhas");
  }
});
