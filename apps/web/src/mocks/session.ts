import { PERMISSION_CODES, type SessionContext, type PermissionCode, type NotificationItem } from "@sl/contracts";
export type MockProfile = "admin" | "recepcao" | "aplicador" | "gerente" | "auditor";
const profileUserIds: Record<MockProfile, string> = Object.fromEntries(
  Object.entries({ admin: 1, gerente: 2, auditor: 7, recepcao: 4, aplicador: 6 }).map(([profile, id]) => [
    profile,
    `10000000-0000-4000-8000-${id.toString().padStart(12, "0")}`,
  ]),
) as Record<MockProfile, string>;
// Identidade do perfil fictício; rótulos de apresentação e permissões não definem o vínculo.
export function isNetworkProfile(session: SessionContext): boolean {
  return session.user.id === profileUserIds.admin;
}
export const profilePermissions: Record<MockProfile, PermissionCode[]> = {
  admin: [...PERMISSION_CODES],
  gerente: [
    ...PERMISSION_CODES.filter((code) => code.endsWith(".read") && code !== "admin.audit.read"),
    "dashboard.view",
    "admin.users.manage",
    "patients.write",
    "patients.identifiers.reveal",
  ],
  auditor: [...PERMISSION_CODES.filter((code) => code.endsWith(".read")), "dashboard.view"],
  recepcao: [
    "dashboard.view",
    "patients.read",
    "patients.write",
    "patients.identifiers.reveal",
    "appointments.read",
    "sales.read",
  ],
  aplicador: ["dashboard.view", "appointments.read", "applications.read", "stock.read"],
};
export function getMockProfile(value: string | null, production = process.env.NODE_ENV === "production"): MockProfile {
  return !production && (value === "recepcao" || value === "aplicador" || value === "gerente" || value === "auditor")
    ? value
    : "admin";
}
export function getMockSession(profile: MockProfile = "admin"): SessionContext {
  const session: SessionContext = {
    user: {
      id: profileUserIds[profile],
      name: {
        admin: "Marina Exemplo",
        gerente: "Bruno Modelo",
        auditor: "Gabi Exemplo",
        recepcao: "Davi Exemplo",
        aplicador: "Felipe Teste",
      }[profile],
      email: {
        admin: "marina@example.test",
        gerente: "pessoa2@example.test",
        auditor: "pessoa7@example.test",
        recepcao: "pessoa4@example.test",
        aplicador: "pessoa6@example.test",
      }[profile],
      avatarUrl: null,
      roleLabel: {
        admin: "Administradora",
        recepcao: "Recepção",
        aplicador: "Enfermagem",
        gerente: "Gerente de unidade",
        auditor: "Auditor",
      }[profile],
      mfaEnrolled: ["admin", "gerente", "auditor"].includes(profile),
      mfaRequired: ["admin", "gerente", "auditor"].includes(profile),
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
    // Administrador e Auditor são papéis de rede no catálogo do sistema; os demais, de unidade.
    networkPermissions: profile === "admin" || profile === "auditor" ? [...profilePermissions[profile]] : [],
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
