import { PERMISSION_CODES, type SessionContext, type PermissionCode, type NotificationItem } from "@sl/contracts";
export type MockProfile = "admin" | "recepcao" | "aplicador";
export const profilePermissions: Record<MockProfile, PermissionCode[]> = {
  admin: [...PERMISSION_CODES],
  recepcao: ["dashboard.view", "patients.read", "appointments.read", "sales.read"],
  aplicador: ["dashboard.view", "appointments.read", "applications.read", "stock.read"],
};
export function getMockProfile(value: string | null, production = process.env.NODE_ENV === "production"): MockProfile {
  return !production && (value === "recepcao" || value === "aplicador") ? value : "admin";
}
export function getMockSession(profile: MockProfile = "admin"): SessionContext {
  return {
    user: {
      id: "10000000-0000-4000-8000-000000000001",
      name: "Marina Exemplo",
      email: "marina@example.test",
      avatarUrl: null,
      roleLabel: { admin: "Administradora", recepcao: "Recepção", aplicador: "Enfermagem" }[profile],
      mfaEnrolled: profile === "admin",
      mfaRequired: profile === "admin",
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
        legalEntityName: "Saúde Livre Nordeste · CNPJ demo 02",
      },
    ],
    activeUnitId: "20000000-0000-4000-8000-000000000001",
    permissions: [...profilePermissions[profile]],
    session: { expiresAt: "2026-11-06T23:00:00Z", idleExpiresAt: "2026-11-06T12:30:00Z" },
  };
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
