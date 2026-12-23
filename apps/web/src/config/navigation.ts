import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowRightLeft,
  ArrowUpFromLine,
  BadgePercent,
  Banknote,
  BookOpen,
  BookText,
  Boxes,
  Building2,
  CalendarCheck,
  CalendarClock,
  CalendarDays,
  CalendarSync,
  ChartNoAxesColumn,
  ChartNoAxesCombined,
  ClipboardCheck,
  FileArchive,
  FileDown,
  FileUp,
  FileWarning,
  HandCoins,
  Handshake,
  Inbox,
  Landmark,
  LayoutDashboard,
  ListChecks,
  ListTree,
  Package,
  PackageX,
  ReceiptText,
  Scale,
  Scissors,
  ScrollText,
  Send,
  Settings,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  SlidersHorizontal,
  Syringe,
  Truck,
  UserCog,
  Users,
  Wallet,
  Warehouse,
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
  /** A permissão vale só por um papel da rede toda: a tela não é de uma unidade. */
  network?: true;
  status: "available" | "soon";
  /** Subtítulo do item dentro do grupo: o Financeiro com a tela nova (ADR-0064). */
  section?: string;
  /** Outros nomes que a busca do sistema também acha. */
  keywords?: string;
  /** Contador ao lado do item. Só com número real vindo da API (nenhum item tem no M01). */
  badge?: number;
};
export type NavigationGroup = { label: string; items: NavigationItem[] };
/** Os oito grupos do menu (ADR-0052). O nome também abre a trilha das telas. */
export const GROUPS = {
  overview: "Visão geral",
  care: "Atendimento",
  commercial: "Comercial",
  supplies: "Suprimentos e estoque",
  finance: "Financeiro",
  fiscal: "Fiscal",
  accounting: "Contábil",
  management: "Gestão e administração",
} as const;
/** O menu só mostra tela que existe: o item de uma etapa nova do ADR-0052 entra quando ela for publicada. */
export const navigation: NavigationGroup[] = [
  {
    label: GROUPS.overview,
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
    label: GROUPS.care,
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
      {
        id: "application-sends",
        label: "Envio ao DATASUS",
        href: "/aplicacoes/envios",
        icon: Send,
        permission: "applications.read",
        status: "available",
      },
    ],
  },
  {
    label: GROUPS.commercial,
    items: [
      {
        id: "sales",
        label: "Vendas",
        href: "/vendas",
        icon: ShoppingBag,
        permission: "sales.read",
        status: "available",
      },
      {
        id: "packages",
        label: "Pacotes e planos",
        href: "/pacotes",
        icon: Package,
        anyPermission: ["packages.read", "stock.read", "sales.read", "reports.read"],
        status: "available",
      },
      {
        id: "companies",
        label: "Empresas e contratos",
        keywords: "convênios empresas conveniadas",
        href: "/empresas",
        icon: Handshake,
        permission: "companies.read",
        status: "available",
      },
    ],
  },
  {
    label: GROUPS.supplies,
    items: [
      {
        id: "catalog",
        label: "Catálogo de vacinas e insumos",
        href: "/catalogo",
        icon: BookOpen,
        permission: "stock.read",
        status: "available",
      },
      {
        id: "stock",
        label: "Estoque e lotes",
        href: "/estoque",
        icon: Boxes,
        permission: "stock.read",
        status: "available",
      },
      {
        id: "stock-transfers",
        label: "Transferências entre unidades",
        href: "/estoque/transferencias",
        icon: ArrowLeftRight,
        permission: "stock.read",
        status: "available",
      },
      {
        id: "stock-losses",
        label: "Perdas e avarias",
        href: "/estoque/perdas",
        icon: PackageX,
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
    label: GROUPS.finance,
    items: [
      {
        id: "cash",
        label: "Frente de caixa",
        href: "/caixa",
        icon: Banknote,
        permission: "sales.cash.operate",
        status: "available",
      },
      {
        id: "finance",
        label: "Fluxo de caixa",
        href: "/financeiro",
        icon: Wallet,
        permission: "finance.read",
        status: "available",
      },
      {
        id: "payables",
        label: "Contas a pagar",
        href: "/financeiro/pagar",
        icon: ArrowUpFromLine,
        permission: "finance.read",
        status: "available",
      },
      {
        id: "receivables",
        label: "Contas a receber",
        href: "/financeiro/receber",
        icon: ArrowDownToLine,
        permission: "finance.read",
        status: "available",
      },
      {
        id: "customer-advances",
        label: "Adiantamento de clientes",
        href: "/financeiro/adiantamentos",
        icon: HandCoins,
        permission: "finance.read",
        status: "available",
      },
      {
        id: "reconciliation",
        label: "Conciliação bancária e cartões",
        href: "/financeiro/conciliacao",
        icon: ListChecks,
        permission: "finance.read",
        status: "available",
      },
    ],
  },
  {
    label: GROUPS.fiscal,
    items: [
      {
        id: "fiscal",
        label: "Notas emitidas",
        href: "/fiscal",
        icon: ReceiptText,
        permission: "fiscal.read",
        status: "available",
      },
      {
        id: "fiscal-distribution",
        label: "Emitidas e recebidas",
        href: "/fiscal/emitidas-e-recebidas",
        icon: Inbox,
        permission: "fiscal.read",
        network: true,
        status: "available",
      },
      {
        id: "fiscal-inbound",
        label: "Notas de entrada (XML)",
        href: "/fiscal/entradas",
        icon: FileDown,
        permission: "fiscal.read",
        status: "available",
      },
      {
        id: "fiscal-credits",
        label: "Créditos de CBS e IBS",
        href: "/fiscal/creditos",
        icon: BadgePercent,
        permission: "fiscal.read",
        status: "available",
      },
      {
        id: "fiscal-advance-taxes",
        label: "Antecipação de CBS e IBS",
        href: "/fiscal/antecipacao",
        icon: CalendarClock,
        permission: "fiscal.read",
        status: "available",
      },
      {
        id: "fiscal-assessments",
        label: "Apuração de CBS e IBS",
        href: "/fiscal/apuracao",
        icon: Landmark,
        permission: "fiscal.assessment.read",
        network: true,
        status: "available",
      },
      {
        id: "fiscal-withholdings",
        label: "Retenções na fonte",
        href: "/fiscal/retencoes",
        icon: Scissors,
        permission: "fiscal.read",
        status: "available",
      },
      {
        id: "fiscal-settings",
        label: "Configuração fiscal",
        href: "/fiscal/configuracao",
        icon: SlidersHorizontal,
        permission: "fiscal.settings.manage",
        network: true,
        status: "available",
      },
    ],
  },
  {
    label: GROUPS.accounting,
    items: [
      {
        id: "accounting-statement",
        label: "DRE",
        href: "/contabil/dre",
        icon: ChartNoAxesColumn,
        permission: "accounting.read",
        network: true,
        status: "available",
      },
      {
        id: "accounting-entries",
        label: "Lançamentos",
        href: "/contabil/lancamentos",
        icon: BookText,
        permission: "accounting.read",
        network: true,
        status: "available",
      },
      {
        id: "accounting-trial-balance",
        label: "Balancete",
        href: "/contabil/balancete",
        icon: Scale,
        permission: "accounting.read",
        network: true,
        status: "available",
      },
      {
        id: "accounting-losses",
        label: "Perdas de vacina",
        href: "/contabil/perdas",
        icon: FileWarning,
        permission: "accounting.read",
        network: true,
        status: "available",
      },
      {
        id: "accounting-assets",
        label: "Imobilizado",
        href: "/contabil/imobilizado",
        icon: Warehouse,
        permission: "accounting.read",
        network: true,
        status: "available",
      },
      {
        id: "accounting-closing",
        label: "Fechamento do mês",
        href: "/contabil/fechamento",
        icon: CalendarCheck,
        permission: "accounting.read",
        network: true,
        status: "available",
      },
      {
        id: "accounting-chart",
        label: "Plano de contas",
        href: "/contabil/plano-de-contas",
        icon: ListTree,
        permission: "accounting.read",
        network: true,
        status: "available",
      },
      {
        id: "accounting-export",
        label: "Exportação contábil",
        href: "/contabil/exportacao",
        icon: FileArchive,
        permission: "fiscal.export",
        network: true,
        status: "available",
      },
    ],
  },
  {
    label: GROUPS.management,
    items: [
      {
        id: "reports",
        label: "Relatórios",
        href: "/relatorios",
        icon: ChartNoAxesCombined,
        permission: "reports.read",
        status: "available",
      },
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
        icon: UserCog,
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
        icon: ScrollText,
        permission: "admin.audit.read",
        status: "available",
      },
      {
        id: "imports",
        label: "Importar planilhas",
        href: "/importar-planilhas",
        icon: FileUp,
        permission: "admin.data.import",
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
/**
 * (ADR-0064) O Financeiro com a tela nova: a navegação das dez rotas fica só aqui, em quatro grupos curtos. O caixa é o
 * item da frente de caixa (ou a gestão, com o PDV), que não muda de regra.
 */
const financeItem = (
  section: string,
  id: string,
  label: string,
  path: string,
  icon: LucideIcon,
  extra: Partial<NavigationItem> = {},
): NavigationItem => ({
  id,
  section,
  label,
  href: `/financeiro${path}`,
  icon,
  permission: "finance.read",
  status: "available",
  ...extra,
});
const [cashItem] = navigation.find((g) => g.label === GROUPS.finance)!.items;
export const FINANCE_SECTIONS = {
  overview: "Visão geral",
  titles: "Recebimentos e pagamentos",
  banks: "Bancos",
  admin: "Administração",
} as const;
export const financeWorkspaceItems: NavigationItem[] = [
  financeItem(FINANCE_SECTIONS.overview, "finance", "Fluxo de caixa", "", Wallet),
  { ...cashItem!, section: FINANCE_SECTIONS.overview },
  {
    id: "cash-review",
    section: FINANCE_SECTIONS.overview,
    label: "Conferência de caixas",
    href: "/vendas/aprovacoes",
    icon: ClipboardCheck,
    anyPermission: ["finance.read", "finance.write"],
    status: "available",
  },
  financeItem(FINANCE_SECTIONS.titles, "receivables", "Contas a receber", "/receber", ArrowDownToLine),
  financeItem(FINANCE_SECTIONS.titles, "payables", "Contas a pagar", "/pagar", ArrowUpFromLine),
  financeItem(FINANCE_SECTIONS.titles, "customer-advances", "Adiantamento de clientes", "/adiantamentos", HandCoins),
  financeItem(FINANCE_SECTIONS.titles, "recurring-payables", "Despesas fixas", "/despesas-fixas", CalendarSync),
  financeItem(FINANCE_SECTIONS.banks, "finance-accounts", "Contas e extratos", "/contas", Landmark),
  financeItem(FINANCE_SECTIONS.banks, "finance-transfers", "Transferências", "/transferencias", ArrowRightLeft),
  financeItem(FINANCE_SECTIONS.banks, "reconciliation", "Conciliação", "/conciliacao", ListChecks),
  financeItem(
    FINANCE_SECTIONS.admin,
    "finance-settings",
    "Configurações do Financeiro",
    "/configuracoes",
    SlidersHorizontal,
  ),
  financeItem(FINANCE_SECTIONS.admin, "intercompany", "Acerto entre CNPJs", "/acerto-entre-cnpjs", Scale, {
    network: true,
  }),
];
/**
 * O menu do papel. `networkPermissions` são as permissões dos papéis da rede toda; sem elas, os itens de rede não
 * aparecem. `catalog`: o catálogo novo está ligado na unidade ativa, e quem vende também o consulta (ADR-0060). `pdv`:
 * Vendas e Caixa está ligado na unidade ativa (ADR-0063): a venda e o próprio caixa ficam em Comercial, e o Financeiro
 * ganha a gestão das mesmas sessões. `finance`: a tela nova do Financeiro (ADR-0064). `center`: a Central de Vacinação está
 * ligada na unidade ativa (ADR-0068), e quem vende e agenda também vê a fila e os retornos. Só experiência de uso: quem
 * autoriza é a API.
 */
export function visibleNavigation(
  permissions: PermissionCode[],
  networkPermissions: PermissionCode[] = [],
  {
    catalog = false,
    pdv = false,
    finance = false,
    center = false,
  }: { catalog?: boolean; pdv?: boolean; finance?: boolean; center?: boolean } = {},
) {
  const named = (item: NavigationItem): NavigationItem => {
    if (center && item.id === "applications") return { ...item, label: "Central de Vacinação" };
    if (!pdv) return item;
    if (item.id === "sales") return { ...item, label: "Vendas e Caixa (PDV)" };
    if (item.id !== "cash") return item;
    // Quem só opera o caixa, sem ver vendas, não tem a aba do balcão: continua com a entrada direta.
    if (permissions.includes("sales.cash.operate") && !permissions.includes("sales.read"))
      return { ...item, label: "Meu caixa" };
    return {
      ...item,
      label: "Gestão de caixas",
      href: "/financeiro/caixas",
      permission: undefined,
      anyPermission: ["sales.approve", "finance.read", "finance.write"],
    };
  };
  const allows = (item: NavigationItem) => {
    if (item.id === "catalog" && catalog && permissions.includes("sales.read")) return true;
    // Com o PDV, a gestão de caixas já traz a conferência; quem aprova vendas chega a ela por Vendas.
    if (item.id === "cash-review" && (pdv || permissions.includes("sales.approve"))) return false;
    const granted = item.network ? networkPermissions : permissions;
    if (item.anyPermission) return item.anyPermission.some((p) => granted.includes(p));
    if (!item.permission || granted.includes(item.permission)) return true;
    if (item.id !== "applications") return false;
    if (granted.includes("applications.write")) return true;
    // A recepção acompanha a fila e os retornos na Central, sem os dados clínicos.
    return center && granted.includes("sales.read") && granted.includes("appointments.manage");
  };
  return navigation
    .map((group) => ({
      ...group,
      items: (finance && group.label === GROUPS.finance ? financeWorkspaceItems : group.items)
        .map(named)
        .filter(allows),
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
