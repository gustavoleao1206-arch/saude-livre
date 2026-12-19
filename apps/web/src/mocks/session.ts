import { PERMISSION_CODES, type SessionContext, type PermissionCode, type NotificationItem } from "@sl/contracts";
export type MockProfile = "caixa" | "financeiro" | "admin" | "recepcao" | "aplicador" | "gerente" | "auditor";
const profileUserIds: Record<MockProfile, string> = Object.fromEntries(
  Object.entries({ admin: 1, caixa: 5, financeiro: 3, gerente: 2, auditor: 7, recepcao: 4, aplicador: 6 }).map(
    ([profile, id]) => [profile, `10000000-0000-4000-8000-${id.toString().padStart(12, "0")}`],
  ),
) as Record<MockProfile, string>;
// Identidade do perfil fictício; rótulos de apresentação e permissões não definem o vínculo.
export function isNetworkProfile(session: SessionContext): boolean {
  return session.user.id === profileUserIds.admin;
}
export const profilePermissions: Record<MockProfile, PermissionCode[]> = {
  admin: [...PERMISSION_CODES],
  caixa: ["packages.read", "dashboard.view", "patients.read", "sales.read", "sales.write", "sales.cash.operate"],
  financeiro: [
    "reports.read",
    "reports.export",
    "companies.read",
    "companies.manage",
    "finance.read",
    "finance.write",
    "finance.approve",
    "finance.settings.manage",
    // M13: notas, configuração de cada CNPJ e o pacote do contador, como o papel Financeiro do sistema.
    "fiscal.read",
    "fiscal.write",
    "fiscal.settings.manage",
    "fiscal.export",
    // ADR-0056: o Contábil, só da rede.
    "accounting.read",
    "accounting.manage",
    "accounting.close",
    "dashboard.view",
    "stock.read",
    // ADR-0045 (0.50.0): custos, preços e margens do estoque.
    "stock.costs.read",
    "purchases.read",
    "purchases.approve",
    "suppliers.read",
    "suppliers.manage",
  ],
  gerente: [
    "reports.export",
    "crm.contact",
    "appointments.manage",
    "appointments.settings",
    // (0.49.0, ADR-0044) A fila de atendimento e o encaixe extraordinário, como o papel Gerente do sistema.
    "appointments.attend",
    "appointments.fit_in_extra",
    "sales.write",
    "sales.cash.operate",
    "sales.approve",
    ...PERMISSION_CODES.filter(
      (code) => code.endsWith(".read") && code !== "admin.audit.read" && code !== "accounting.read",
    ),
    "dashboard.view",
    "admin.users.manage",
    "patients.write",
    "patients.identifiers.reveal",
    "stock.receive",
    "stock.loss",
    "stock.block",
    "stock.quality.release",
    "stock.adjust",
    "stock.count",
    "stock.settings.manage",
    "stock.temperature.record",
    "purchases.write",
    "purchases.approve",
  ],
  auditor: [...PERMISSION_CODES.filter((code) => code.endsWith(".read")), "dashboard.view"],
  recepcao: [
    "crm.read",
    "crm.contact",
    "packages.read",
    "appointments.manage",
    "sales.write",
    "sales.cash.operate",
    "dashboard.view",
    "patients.read",
    "patients.write",
    "patients.identifiers.reveal",
    "appointments.read",
    "appointments.attend",
    "sales.read",
  ],
  aplicador: [
    "dashboard.view",
    "appointments.read",
    "appointments.attend",
    "applications.read",
    "stock.read",
    "stock.receive",
    "stock.loss",
    "stock.block",
    "stock.count",
    "stock.temperature.record",
  ],
};
export function getMockProfile(value: string | null, production = process.env.NODE_ENV === "production"): MockProfile {
  return !production &&
    (value === "caixa" ||
      value === "financeiro" ||
      value === "recepcao" ||
      value === "aplicador" ||
      value === "gerente" ||
      value === "auditor")
    ? value
    : "admin";
}
export function getMockSession(profile: MockProfile = "admin"): SessionContext {
  const session: SessionContext = {
    user: {
      id: profileUserIds[profile],
      name: {
        caixa: "Eva Caixa Exemplo",
        admin: "Marina Exemplo",
        financeiro: "Carla Financeiro Exemplo",
        gerente: "Bruno Modelo",
        auditor: "Gabi Exemplo",
        recepcao: "Davi Exemplo",
        aplicador: "Felipe Teste",
      }[profile],
      email: {
        caixa: "pessoa5@example.test",
        admin: "marina@example.test",
        financeiro: "pessoa3@example.test",
        gerente: "pessoa2@example.test",
        auditor: "pessoa7@example.test",
        recepcao: "pessoa4@example.test",
        aplicador: "pessoa6@example.test",
      }[profile],
      avatarUrl: null,
      roleLabel: {
        caixa: "Caixa",
        admin: "Administradora",
        financeiro: "Financeiro",
        recepcao: "Recepção",
        aplicador: "Enfermagem",
        gerente: "Gerente de unidade",
        auditor: "Auditor",
      }[profile],
      mfaEnrolled: ["admin", "gerente", "auditor", "financeiro"].includes(profile),
      mfaRequired: ["admin", "gerente", "auditor", "financeiro"].includes(profile),
      mustChangePassword: false,
    },
    tenant: { id: "10000000-0000-4000-8000-000000000002", name: "Rede Saúde Livre · Demo" },
    units: [
      {
        id: "20000000-0000-4000-8000-000000000001",
        name: "Ponta Verde",
        code: "MCZ-01",
        timezone: "America/Maceio",
        city: "Maceió",
        uf: "AL",
        legalEntityId: "30000000-0000-4000-8000-000000000001",
        legalEntityCnpj: "11222333000181",
        legalEntityName: "Saúde Livre Alagoas · CNPJ demo 01",
      },
      {
        id: "20000000-0000-4000-8000-000000000002",
        name: "Arapiraca",
        code: "ARA-01",
        timezone: "America/Maceio",
        city: "Arapiraca",
        uf: "AL",
        legalEntityId: "30000000-0000-4000-8000-000000000001",
        legalEntityCnpj: "11222333000181",
        legalEntityName: "Saúde Livre Alagoas · CNPJ demo 01",
      },
      {
        id: "20000000-0000-4000-8000-000000000003",
        name: "Boa Viagem",
        code: "REC-01",
        timezone: "America/Recife",
        city: "Recife",
        uf: "PE",
        legalEntityId: "30000000-0000-4000-8000-000000000002",
        legalEntityCnpj: "12ABC34501DE35",
        legalEntityName: "Saúde Livre Nordeste · CNPJ demo 02",
      },
      {
        id: "20000000-0000-4000-8000-000000000004",
        name: "Manaíra",
        code: "JPA-01",
        timezone: "America/Fortaleza",
        city: "João Pessoa",
        uf: "PB",
        legalEntityId: "30000000-0000-4000-8000-000000000002",
        legalEntityCnpj: "12ABC34501DE35",
        legalEntityName: "Saúde Livre Nordeste · CNPJ demo 02",
      },
      {
        id: "20000000-0000-4000-8000-000000000005",
        name: "Petrópolis",
        code: "NAT-01",
        timezone: "America/Fortaleza",
        city: "Natal",
        uf: "RN",
        legalEntityId: "30000000-0000-4000-8000-000000000002",
        legalEntityCnpj: "12ABC34501DE35",
        legalEntityName: "Saúde Livre Nordeste · CNPJ demo 02",
      },
    ],
    activeUnitId: "20000000-0000-4000-8000-000000000001",
    permissions: [...profilePermissions[profile]],
    // Administrador, Auditor e Financeiro têm permissões de rede; os demais, de unidade.
    networkPermissions: ["admin", "auditor", "financeiro"].includes(profile) ? [...profilePermissions[profile]] : [],
    session: { expiresAt: "2026-11-06T23:00:00Z", idleExpiresAt: "2026-11-06T12:30:00Z" },
  };
  if (profile === "gerente") session.units = session.units.filter((unit) => unit.id === session.activeUnitId);
  return session;
}
export const mockNotifications: NotificationItem[] = [
  {
    id: "40000000-0000-4000-8000-000000000001",
    kind: "lot_expiring",
    title: "Lotes próximos do vencimento",
    description: "3 lotes precisam de atenção nos próximos 30 dias.",
    createdAt: "2026-11-06T12:00:00Z",
    readAt: null,
    href: "/estoque",
  },
  {
    id: "40000000-0000-4000-8000-000000000002",
    kind: "appointment",
    title: "Sua agenda de hoje",
    description: "Há 24 agendamentos na unidade de demonstração.",
    createdAt: "2026-11-06T11:00:00Z",
    readAt: null,
    href: "/agendamentos",
  },
  {
    id: "40000000-0000-4000-8000-000000000003",
    kind: "system",
    title: "Bem-vinda ao Saúde Livre",
    description: "Este ambiente utiliza apenas dados fictícios.",
    createdAt: "2026-11-06T10:00:00Z",
    readAt: null,
    href: null,
  },
];
