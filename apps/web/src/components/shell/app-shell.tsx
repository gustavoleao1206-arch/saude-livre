"use client";
import Link from "next/link";
import { Fragment, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { LogOut, UserRound, FlaskConical } from "lucide-react";
import type { SessionContext } from "@sl/contracts";
import { toast } from "sonner";
import { SessionProvider, useActiveUnit, useSession } from "@/lib/session/session-provider";
import { previousPackageArea } from "@/features/packages/area-memory";
import { logout } from "@/features/auth/data";
import { problemMessage } from "@/lib/api/problem";
import { initials } from "@/lib/format";
import { visibleNavigation, type NavigationItem } from "@/config/navigation";
import { CatalogViewProvider, useCatalogView } from "@/features/catalog/workspace/rollout";
import { PdvUnitsProvider } from "@/features/sales/pdv/rollout";
import { usePdvMenu } from "@/features/sales/rollout";
import { FinanceUnitsProvider, useFinanceWorkspace } from "@/features/finance/workspace/rollout";
import { CenterUnitsProvider, useCenterView } from "@/features/applications/center/rollout";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { BrandLogo } from "./brand-logo";
import { HeaderUnitSelector, UnitSelector } from "./unit-selector";
import { GlobalSearch } from "./global-search";
import { Notifications } from "./notifications";
import { ThemeMenu } from "./theme-menu";
/** Com o PDV, o balcão, a venda e o próprio caixa são a mesma área: o item continua marcado nas abas dela. */
function current(item: NavigationItem, pathname: string, pdv: boolean) {
  if (pathname === item.href) return true;
  // (ADR-0064) O detalhe da conta bancária, da despesa fixa e as telas da configuração marcam o item de onde se abrem.
  if (item.section && FINANCE_CHILDREN[item.id]?.some((path) => pathname.startsWith(path))) return true;
  return pdv && item.id === "sales" && (pathname === "/caixa" || pathname.startsWith("/vendas/"));
}
const FINANCE_CHILDREN: Record<string, readonly string[]> = {
  "finance-accounts": ["/financeiro/contas/", "/financeiro/saldo-inicial"],
  "recurring-payables": ["/financeiro/despesas-fixas/"],
  "finance-settings": ["/financeiro/categorias", "/financeiro/adquirentes", "/financeiro/unidade"],
};
function AppSidebar() {
  const router = useRouter();
  const session = useSession();
  const { permissions, networkPermissions } = session;
  const catalog = useCatalogView().available;
  const pdv = usePdvMenu();
  const finance = useFinanceWorkspace();
  const center = useCenterView().enabled;
  const { state, isMobile, setOpenMobile } = useSidebar();
  const pathname = usePathname();
  const compact = state === "collapsed" && !isMobile;
  const menu = useRef<HTMLElement>(null);
  useEffect(() => {
    // O Financeiro fica no fim do menu: o item da tela aberta precisa aparecer sem a pessoa rolar.
    if (finance) menu.current?.querySelector("[aria-current]")?.scrollIntoView?.({ block: "nearest" });
  }, [finance, pathname]);
  return (
    <Sidebar collapsible="icon" className="print:hidden">
      <SidebarHeader className="px-4 py-4">
        <BrandLogo compact={compact} session={session} />
        {!compact && <UnitSelector placement="sidebar" />}
      </SidebarHeader>
      <SidebarContent>
        <nav ref={menu} aria-label="Navegação principal">
          {visibleNavigation(permissions, networkPermissions, { catalog, pdv, finance, center }).map((group) => (
            <SidebarGroup key={group.label} className="px-3 py-1">
              <SidebarGroupLabel className="text-[10px] font-semibold uppercase tracking-widest">
                {group.label}
              </SidebarGroupLabel>
              <SidebarMenu>
                {group.items.map((item, index) => (
                  <Fragment key={item.id}>
                    {!compact && item.section && item.section !== group.items[index - 1]?.section && (
                      <li className="px-2 pt-2 pb-0.5 text-[11px] font-medium text-sidebar-foreground/75 first:pt-0">
                        {item.section}
                      </li>
                    )}
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        asChild={item.status === "available"}
                        isActive={current(item, pathname, pdv)}
                        tooltip={item.label + (item.status === "soon" ? " · Em breve" : "")}
                        aria-label={item.label}
                        aria-disabled={item.status === "soon" || undefined}
                        onClick={() => {
                          if (item.status === "available") setOpenMobile(false);
                        }}
                        className="gap-3"
                      >
                        {item.status === "available" ? (
                          <Link
                            className="scroll-my-6"
                            href={item.href}
                            aria-current={
                              pathname === item.href ? "page" : current(item, pathname, pdv) ? "true" : undefined
                            }
                            onNavigate={
                              item.id === "packages"
                                ? (event) => {
                                    const area = previousPackageArea(session);
                                    if (!area || area === item.href) return;
                                    event.preventDefault();
                                    router.push(area);
                                  }
                                : undefined
                            }
                          >
                            <item.icon />
                            <span className={compact ? "sr-only" : "truncate"}>{item.label}</span>
                            {!compact && item.badge && (
                              <span className="ml-auto rounded bg-sidebar-accent px-1.5 text-[10px] tabular-nums">
                                {item.badge}
                              </span>
                            )}
                          </Link>
                        ) : (
                          <>
                            <item.icon />
                            <span className={compact ? "sr-only" : "truncate"}>{item.label}</span>
                            {!compact && (
                              <span className="ml-auto shrink-0 rounded border border-sidebar-border px-1 text-[9px]">
                                Em breve
                              </span>
                            )}
                          </>
                        )}
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  </Fragment>
                ))}
              </SidebarMenu>
            </SidebarGroup>
          ))}
        </nav>
      </SidebarContent>
      {session.demonstration !== false && (
        <SidebarFooter className="border-t border-sidebar-border p-4">
          <div className="flex items-center gap-2 text-xs text-sidebar-foreground">
            <FlaskConical className="size-4 shrink-0" />
            {!compact && <span>Ambiente de demonstração</span>}
          </div>
        </SidebarFooter>
      )}
    </Sidebar>
  );
}
function UserMenu() {
  const { user } = useSession();
  const { activeUnit } = useActiveUnit();
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  async function signOut() {
    if (leaving) return;
    setLeaving(true);
    try {
      // Encerra a sessão na API (o cookie é apagado na resposta) antes de sair da área logada.
      await logout();
      router.replace("/login");
      router.refresh();
    } catch (error) {
      toast.error(problemMessage(error));
      setLeaving(false);
    }
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="size-10 p-0 xl:w-auto xl:gap-2 xl:px-2" aria-label="Menu do usuário">
          <Avatar>
            <AvatarFallback className="bg-secondary font-semibold text-secondary-foreground" aria-hidden="true">
              {initials(user.name)}
            </AvatarFallback>
          </Avatar>
          <span className="hidden text-left xl:block">
            <span className="block text-xs font-semibold">{user.name}</span>
            <span className="block text-[10px] font-normal text-muted-foreground">{user.roleLabel}</span>
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel>
          <span className="block text-sm text-foreground">{user.name}</span>
          <span className="block break-all font-normal">{user.email}</span>
          <span className="mt-2 block font-normal">
            {user.roleLabel} · {activeUnit.name}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/meu-perfil">
            <UserRound />
            Meu perfil
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={leaving} onSelect={() => void signOut()}>
          <LogOut />
          Sair
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
export function AppShell({
  children,
  defaultOpen,
  session,
  catalogUnits = [],
  pdvUnits = [],
  financeUnits = [],
  centerUnits = [],
}: {
  children: React.ReactNode;
  defaultOpen: boolean;
  session: SessionContext;
  /** As unidades com o catálogo novo: quem só vende vê o item do menu apenas nelas (ADR-0060). */
  catalogUnits?: readonly string[];
  /** As unidades com Vendas e Caixa (PDV) ligado: o menu e as telas mudam juntos (ADR-0063). */
  pdvUnits?: readonly string[];
  /** As unidades com a tela nova do Financeiro: o menu e as telas mudam juntos (ADR-0064). */
  financeUnits?: readonly string[];
  /** As unidades com a Central de Vacinação: o nome no menu e a tela mudam juntos (ADR-0068). */
  centerUnits?: readonly string[];
}) {
  return (
    <SessionProvider session={session}>
      <CatalogViewProvider units={catalogUnits}>
        <PdvUnitsProvider units={pdvUnits}>
          <FinanceUnitsProvider units={financeUnits}>
            <CenterUnitsProvider units={centerUnits}>
              <SidebarProvider defaultOpen={defaultOpen}>
                <a
                  href="#conteudo"
                  className="print:hidden sr-only z-50 rounded bg-card p-3 focus:not-sr-only focus:fixed"
                >
                  Pular para o conteúdo
                </a>
                <AppSidebar />
                <div className="min-w-0 flex-1">
                  <header className="print:hidden sticky top-0 z-20 flex h-20 items-center gap-1 border-b bg-card px-3 sm:gap-3 sm:px-6">
                    <SidebarTrigger className="size-10 shrink-0" />
                    <HeaderUnitSelector />
                    <div className="ml-auto flex items-center gap-0 sm:gap-2">
                      <GlobalSearch />
                      <Notifications />
                      <ThemeMenu />
                      <UserMenu />
                    </div>
                  </header>
                  <main
                    id="conteudo"
                    tabIndex={-1}
                    className="mx-auto max-w-[1680px] space-y-6 p-4 outline-none sm:p-6 xl:p-8"
                  >
                    {children}
                  </main>
                  <footer className="print:hidden px-4 pb-6 text-xs text-muted-foreground sm:px-6 xl:px-8">
                    SAÚDE LIVRE CRM{session.demonstration !== false && " · Dados fictícios para demonstração"}
                  </footer>
                </div>
              </SidebarProvider>
            </CenterUnitsProvider>
          </FinanceUnitsProvider>
        </PdvUnitsProvider>
      </CatalogViewProvider>
    </SessionProvider>
  );
}
