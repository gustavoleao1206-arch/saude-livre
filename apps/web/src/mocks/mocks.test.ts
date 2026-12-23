import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { SessionContextSchema, NotificationItemSchema } from "@sl/contracts";
import { getMockSession, getMockProfile, mockNotifications, type MockProfile } from "./session";
import { appointments, AppointmentSchema, stockAlerts, StockAlertSchema, sales, SalesPointSchema } from "./dashboard";
import { GROUPS, navigation, visibleNavigation } from "@/config/navigation";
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
  it("monta o menu de cada papel nos oito grupos, e o Contábil só aparece para papel da rede", () => {
    const menu = (profile: MockProfile) => {
      const session = getMockSession(profile);
      return Object.fromEntries(
        visibleNavigation(session.permissions, session.networkPermissions).map((group) => [
          group.label,
          group.items.map((item) => item.label),
        ]),
      );
    };
    const accounting = [
      "DRE",
      "Lançamentos",
      "Balancete",
      "Perdas de vacina",
      "Imobilizado",
      "Fechamento do mês",
      "Plano de contas",
      "Exportação contábil",
    ];
    expect(menu("admin")).toEqual({
      "Visão geral": ["Dashboard"],
      Atendimento: ["Pacientes", "Agendamentos", "Aplicações", "Envios ao DataSUS"],
      Comercial: ["Vendas", "Pacotes e planos", "Empresas e contratos"],
      "Suprimentos e estoque": [
        "Catálogo de vacinas e insumos",
        "Estoque e lotes",
        "Transferências entre unidades",
        "Perdas e avarias",
        "Compras",
        "Fornecedores",
      ],
      Financeiro: [
        "Frente de caixa",
        "Fluxo de caixa",
        "Contas a pagar",
        "Contas a receber",
        "Adiantamento de clientes",
        "Conciliação bancária e cartões",
      ],
      Fiscal: [
        "Notas emitidas",
        "Emitidas e recebidas",
        "Notas de entrada (XML)",
        "Créditos de CBS e IBS",
        "Antecipação de CBS e IBS",
        "Apuração de CBS e IBS",
        "Retenções na fonte",
        "Configuração fiscal",
      ],
      Contábil: accounting,
      "Gestão e administração": [
        "Relatórios",
        "Unidades",
        "Usuários",
        "Papéis e permissões",
        "Auditoria",
        "Importar planilhas",
        "Configurações",
      ],
    });
    expect(Object.keys(menu("admin"))).toEqual(Object.values(GROUPS));
    expect(menu("gerente")).toMatchObject({
      Fiscal: [
        "Notas emitidas",
        "Notas de entrada (XML)",
        "Créditos de CBS e IBS",
        "Antecipação de CBS e IBS",
        "Retenções na fonte",
      ],
    });
    expect(menu("gerente")).not.toHaveProperty("Contábil");
    expect(menu("financeiro")).toMatchObject({ Contábil: accounting });
    expect(menu("caixa")).toMatchObject({ Financeiro: ["Frente de caixa"] });
    for (const profile of ["recepcao", "caixa", "aplicador"] as const) {
      expect(menu(profile)).not.toHaveProperty("Fiscal");
      expect(menu(profile)).not.toHaveProperty("Contábil");
    }
    expect(menu("aplicador")).toEqual({
      "Visão geral": ["Dashboard"],
      Atendimento: ["Agendamentos", "Aplicações", "Envios ao DataSUS"],
      Comercial: ["Pacotes e planos"],
      "Suprimentos e estoque": [
        "Catálogo de vacinas e insumos",
        "Estoque e lotes",
        "Transferências entre unidades",
        "Perdas e avarias",
      ],
    });
  });
  it("sem as permissões de rede, os itens da rede ficam de fora", () => {
    const { permissions } = getMockSession("admin");
    const hrefs = visibleNavigation(permissions).flatMap((group) => group.items.map((item) => item.href));
    for (const href of ["/fiscal/emitidas-e-recebidas", "/fiscal/configuracao", "/contabil/exportacao"])
      expect(hrefs).not.toContain(href);
    expect(hrefs).toContain("/fiscal");
  });
  it("cada item do menu abre uma tela que existe", () => {
    for (const { href } of navigation.flatMap((group) => group.items))
      expect(existsSync(join(process.cwd(), "src/app/(app)", href, "page.tsx")), href).toBe(true);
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
