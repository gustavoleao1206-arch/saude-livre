import {
  LayoutDashboard,
  Users,
  CalendarDays,
  Syringe,
  ShoppingBag,
  Package,
  MessagesSquare,
  Boxes,
  ShoppingCart,
  Truck,
  Wallet,
  ChartNoAxesCombined,
  ReceiptText,
  Building2,
  ShieldCheck,
  Settings,
  type LucideIcon,
} from "lucide-react";
import type { PermissionCode } from "@sl/contracts";
export type NavigationItem = {
  id: string;
  label: string;
  href: string;
  icon: LucideIcon;
  permission?: PermissionCode;
  anyPermission?: PermissionCode[];
  status: "available" | "soon";
  /** Contador ao lado do item. Só com número real vindo da API (nenhum item tem no M01). */
  badge?: number;
};
export type NavigationGroup = { label: string; items: NavigationItem[] };
/** Grupo das telas do Módulo 01 (atalhos do painel). */
export const ADMIN_GROUP_LABEL = "Administração";
export const navigation: NavigationGroup[] = [
  {
    label: "Visão geral",
    items: [
      {
        id: "dashboard",
        label: "Dashboard",
        href: "/dashboard",
        icon: LayoutDashboard,
        permission: "dashboard.view",
        status: "available",
      },
    ],
  },
  {
    label: "Atendimento",
    items: [
      {
        id: "patients",
        label: "Pacientes",
        href: "/pacientes",
        icon: Users,
        permission: "patients.read",
        status: "available",
      },
      {
        id: "appointments",
        label: "Agendamentos",
        href: "/agendamentos",
        icon: CalendarDays,
        permission: "appointments.read",
        status: "available",
      },
      {
        id: "applications",
        label: "Aplicações",
        href: "/aplicacoes",
        icon: Syringe,
        permission: "applications.read",
        status: "available",
      },
    ],
  },
  {
    label: "Comercial",
    items: [
      {
        id: "sales",
        label: "Vendas e caixa",
        href: "/vendas",
        icon: ShoppingBag,
        permission: "sales.read",
        status: "available",
      },
      {
        id: "companies",
        label: "Empresas e contratos",
        href: "/empresas",
        icon: Building2,
        permission: "companies.read",
        status: "available",
      },
      {
        id: "packages",
        label: "Pacotes",
        href: "/pacotes",
        icon: Package,
        permission: "packages.read",
        status: "available",
      },
      {
        id: "package-reports",
        label: "Pacotes · Relatórios",
        href: "/pacotes/relatorios",
        icon: ChartNoAxesCombined,
        anyPermission: ["sales.read", "reports.read"],
        status: "available",
      },
      {
        id: "package-demand",
        label: "Pacotes · Demanda para compras",
        href: "/pacotes/demanda",
        icon: Package,
        anyPermission: ["stock.read", "sales.read", "reports.read"],
        status: "available",
      },
      { id: "crm", label: "CRM", href: "/crm", icon: MessagesSquare, permission: "crm.read", status: "available" },
    ],
  },
  {
    label: "Suprimentos",
    items: [
      {
        id: "catalog",
        label: "Catálogo de vacinas",
        href: "/catalogo",
        icon: Syringe,
        permission: "stock.read",
        status: "available",
      },
      {
        id: "stock",
        label: "Estoque de vacinas",
        href: "/estoque",
        icon: Boxes,
        permission: "stock.read",
        status: "available",
      },
      {
        id: "purchases",
        label: "Compras",
        href: "/compras",
        icon: ShoppingCart,
        permission: "purchases.read",
        status: "available",
      },
      {
        id: "suppliers",
        label: "Fornecedores",
        href: "/fornecedores",
        icon: Truck,
        permission: "suppliers.read",
        status: "available",
      },
    ],
  },
  {
    label: "Gestão",
    items: [
      {
        id: "finance",
        label: "Financeiro",
        href: "/financeiro",
        icon: Wallet,
        permission: "finance.read",
        status: "available",
      },
      {
        id: "reports",
        label: "Relatórios",
        href: "/relatorios",
        icon: ChartNoAxesCombined,
        permission: "reports.read",
        status: "available",
      },
      {
        id: "fiscal",
        label: "Fiscal",
        href: "/fiscal",
        icon: ReceiptText,
        permission: "fiscal.read",
        status: "available",
      },
    ],
  },
  {
    label: ADMIN_GROUP_LABEL,
    items: [
      {
        id: "units",
        label: "Unidades",
        href: "/unidades",
        icon: Building2,
        permission: "admin.units.manage",
        status: "available",
      },
      {
        id: "users",
        label: "Usuários",
        href: "/usuarios",
        icon: ShieldCheck,
        permission: "admin.users.manage",
        status: "available",
      },
      {
        id: "roles",
        label: "Papéis e permissões",
        href: "/papeis",
        icon: ShieldCheck,
        permission: "admin.roles.manage",
        status: "available",
      },
      {
        id: "audit",
        label: "Auditoria",
        href: "/auditoria",
        icon: ReceiptText,
        permission: "admin.audit.read",
        status: "available",
      },
      {
        id: "settings",
        label: "Configurações",
        href: "/configuracoes",
        icon: Settings,
        permission: "admin.settings.manage",
        status: "available",
      },
    ],
  },
];
export function visibleNavigation(permissions: PermissionCode[]) {
  return navigation
    .map((group) => ({
      ...group,
      items: group.items.filter((item) =>
        item.anyPermission
          ? item.anyPermission.some((p) => permissions.includes(p))
          : !item.permission ||
            permissions.includes(item.permission) ||
            (item.id === "applications" && permissions.includes("applications.write")),
      ),
    }))
    .filter((group) => group.items.length);
}
export const quickActions: NavigationItem[] = [
  {
    id: "new-sale",
    label: "Nova venda",
    href: "/vendas/nova",
    icon: ShoppingBag,
    permission: "sales.write",
    status: "available",
  },
  {
    id: "new-appointment",
    label: "Novo agendamento",
    href: "/agendamentos/novo",
    icon: CalendarDays,
    permission: "appointments.manage",
    status: "available",
  },
  {
    id: "new-patient",
    label: "Novo paciente",
    href: "/pacientes/novo",
    icon: Users,
    permission: "patients.write",
    status: "available",
  },
];
