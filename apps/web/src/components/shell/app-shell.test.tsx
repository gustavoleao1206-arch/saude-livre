import { beforeAll, beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "next-themes";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { installBrowserMocks } from "../../../tests/browser-mocks";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { changeActiveUnit } from "@/lib/session/data";
import { logout } from "@/features/auth/data";
import { AppShell } from "./app-shell";
const mock = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => mock,
}));
// Chamadas reais da API substituídas: o shell recebe a sessão do servidor por propriedade.
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
vi.mock("@/features/auth/data", () => ({ logout: vi.fn() }));
vi.mock("@/features/notifications/data", () => ({
  createNotificationsData: () => ({ list: vi.fn().mockResolvedValue({ items: [], unseen: 0 }) }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.clearAllMocks();
  document.cookie = "sidebar_state=; max-age=0; path=/";
  localStorage.clear();
});
afterEach(() => vi.unstubAllEnvs());
function Shell({
  defaultOpen = true,
  profile = "admin",
  demonstration,
}: {
  defaultOpen?: boolean;
  profile?: MockProfile;
  demonstration?: boolean;
}) {
  return (
    <ThemeProvider attribute="class" defaultTheme="light">
      <TooltipProvider>
        <AppShell defaultOpen={defaultOpen} session={{ ...getMockSession(profile), demonstration }}>
          <h1>Conteúdo demo</h1>
        </AppShell>
        <Toaster />
      </TooltipProvider>
    </ThemeProvider>
  );
}
describe("App Shell", () => {
  it.each([true, false])("omite os avisos e o rodapé lateral para dados reais (menu aberto: %s)", (defaultOpen) => {
    vi.stubEnv("NODE_ENV", "production");
    const { container } = render(<Shell defaultOpen={defaultOpen} demonstration={false} />);
    expect(screen.queryByText("Ambiente de demonstração")).not.toBeInTheDocument();
    expect(screen.queryByText(/Dados fictícios para demonstração/)).not.toBeInTheDocument();
    expect(screen.getByRole("contentinfo")).toHaveTextContent(/^SAÚDE LIVRE CRM$/);
    expect(container.querySelector('[data-slot="sidebar-footer"]')).not.toBeInTheDocument();
    expect(container.querySelector(".lucide-flask-conical")).not.toBeInTheDocument();
  });
  it("mantém os avisos e o ícone de demonstração no ambiente de teste", () => {
    const { container } = render(<Shell />);
    expect(screen.getByText("Ambiente de demonstração")).toBeVisible();
    expect(screen.getByRole("contentinfo")).toHaveTextContent(/^SAÚDE LIVRE CRM · Dados fictícios para demonstração$/);
    const sidebarFooter = container.querySelector('[data-slot="sidebar-footer"]');
    expect(sidebarFooter).toHaveTextContent("Ambiente de demonstração");
    expect(sidebarFooter?.querySelector(".lucide-flask-conical")).toBeInTheDocument();
  });
  it("recolhe, expande e persiste a preferência em cookie", async () => {
    const user = userEvent.setup();
    const { container, unmount } = render(<Shell />);
    await user.click(screen.getByRole("button", { name: "Alternar menu lateral" }));
    expect(container.querySelector('[data-slot="sidebar"]')).toHaveAttribute("data-state", "collapsed");
    expect(document.cookie).toContain("sidebar_state=false");
    unmount();
    const restored = document.cookie.includes("sidebar_state=false") ? false : true;
    const next = render(<Shell defaultOpen={restored} />);
    expect(next.container.querySelector('[data-slot="sidebar"]')).toHaveAttribute("data-state", "collapsed");
    await user.click(screen.getByRole("button", { name: "Alternar menu lateral" }));
    expect(document.cookie).toContain("sidebar_state=true");
  });
  it.each([
    ["admin", true, true],
    ["recepcao", true, false],
    ["aplicador", false, true],
  ] as const)("menu renderizado respeita %s", (profile, patients, stock) => {
    render(<Shell profile={profile} />);
    const menu = within(screen.getByRole("navigation", { name: "Navegação principal" }));
    expect(!!menu.queryByRole("link", { name: "Pacientes" })).toBe(patients);
    expect(!!menu.queryByRole("link", { name: "Estoque e lotes" })).toBe(stock);
    // O CRM saiu do menu (pedido do proprietário, 19/12/2026): os retornos seguem em Pacotes e planos.
    expect(menu.queryByRole("link", { name: "CRM" })).not.toBeInTheDocument();
    if (profile === "admin") {
      expect(menu.getByRole("link", { name: "Relatórios" })).toHaveAttribute("href", "/relatorios");
    }
  });
  it.each(["admin", "aplicador", "financeiro"] as const)(
    "menu de %s reúne as entradas em Pacotes e planos",
    (profile) => {
      render(<Shell profile={profile} />);
      const menu = within(screen.getByRole("navigation", { name: "Navegação principal" }));
      expect(menu.getByRole("link", { name: "Pacotes e planos" })).toHaveAttribute("href", "/pacotes");
      expect(menu.queryByRole("link", { name: "Pacotes · Relatórios" })).not.toBeInTheDocument();
      expect(menu.queryByRole("link", { name: "Pacotes · Demanda para compras" })).not.toBeInTheDocument();
      if (profile !== "aplicador") {
        expect(menu.getByRole("link", { name: "Relatórios" })).toHaveAttribute("href", "/relatorios");
      }
    },
  );
  it("busca e troca a unidade ativa pela API e revalida a página", async () => {
    const session = getMockSession("admin");
    const target = session.units.find((unit) => unit.name === "Boa Viagem")!;
    vi.mocked(changeActiveUnit).mockResolvedValue({ ...session, activeUnitId: target.id });
    const user = userEvent.setup();
    render(<Shell />);
    await user.click(screen.getByRole("combobox", { name: "Unidade ativa: Ponta Verde" }));
    await user.type(screen.getByRole("combobox", { name: "Buscar unidade" }), "Recife");
    await user.click(screen.getByRole("option", { name: /Boa Viagem/ }));
    expect(await screen.findByRole("combobox", { name: "Unidade ativa: Boa Viagem" })).toBeVisible();
    expect(changeActiveUnit).toHaveBeenCalledWith(target.id);
    expect(mock.refresh).toHaveBeenCalled();
  });
  it("o menu lateral diz se a unidade ativa é matriz ou filial, com o CNPJ, e o seletor aparece uma vez só", async () => {
    const session = getMockSession("admin");
    const target = session.units.find((unit) => unit.name === "Boa Viagem")!;
    vi.mocked(changeActiveUnit).mockResolvedValue({ ...session, activeUnitId: target.id });
    const user = userEvent.setup();
    const { container } = render(<Shell />);
    const sidebar = within(container.querySelector<HTMLElement>('[data-slot="sidebar"]')!);
    const selector = sidebar.getByRole("combobox", { name: "Unidade ativa: Ponta Verde" });
    expect(selector).toHaveTextContent("Matriz");
    expect(selector).toHaveAccessibleDescription("Matriz, CNPJ 11.222.333/0001-81");
    expect(screen.getAllByRole("combobox", { name: /^Unidade ativa/ })).toHaveLength(1);
    await user.click(selector);
    await user.type(screen.getByRole("combobox", { name: "Buscar unidade" }), "01DE");
    await user.click(screen.getByRole("option", { name: /Boa Viagem.*Filial · CNPJ 12\.ABC\.345\/01DE-35/ }));
    expect(await sidebar.findByRole("combobox", { name: "Unidade ativa: Boa Viagem" })).toHaveAccessibleDescription(
      "Filial, CNPJ 12.ABC.345/01DE-35",
    );
  });
  it("com o menu recolhido, a unidade ativa passa para o cabeçalho com a mesma etiqueta", () => {
    render(<Shell defaultOpen={false} />);
    const selector = within(screen.getByRole("banner")).getByRole("combobox", { name: "Unidade ativa: Ponta Verde" });
    expect(selector).toHaveTextContent("Matriz");
    expect(screen.getAllByRole("combobox", { name: /^Unidade ativa/ })).toHaveLength(1);
  });
  it("mantém a unidade e avisa quando a API recusa a troca", async () => {
    vi.mocked(changeActiveUnit).mockRejectedValue(new ProblemError(problemFromCode("access.unit_not_allowed")));
    const user = userEvent.setup();
    render(<Shell />);
    await user.click(screen.getByRole("combobox", { name: "Unidade ativa: Ponta Verde" }));
    await user.click(screen.getByRole("option", { name: /Arapiraca/ }));
    expect(await screen.findByText(problemFromCode("access.unit_not_allowed").title)).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Unidade ativa: Ponta Verde" })).toBeVisible();
    expect(mock.refresh).not.toHaveBeenCalled();
  });
  it("sair encerra a sessão na API e vai para o login", async () => {
    vi.mocked(logout).mockResolvedValue();
    const user = userEvent.setup();
    render(<Shell />);
    await user.click(screen.getByRole("button", { name: "Menu do usuário" }));
    await user.click(screen.getByRole("menuitem", { name: "Sair" }));
    await waitFor(() => expect(mock.replace).toHaveBeenCalledWith("/login"));
    expect(logout).toHaveBeenCalledTimes(1);
  });
  it.each(["Control", "Meta"])(
    "abre a pesquisa com %s+K só com páginas e ações (sem pacientes fictícios)",
    async (modifier) => {
      const user = userEvent.setup();
      render(<Shell />);
      await user.keyboard(`{${modifier}>}k{/${modifier}}`);
      const dialog = await screen.findByRole("dialog", { name: "Pesquisa global" });
      expect(within(dialog).getByRole("group", { name: "Navegação" })).toBeVisible();
      expect(within(dialog).getByRole("group", { name: "Ações rápidas" })).toBeVisible();
      expect(within(dialog).queryByRole("group", { name: "Pacientes" })).not.toBeInTheDocument();
      expect(dialog.textContent).not.toMatch(/\(demo\)|\*{3}\.\d{3}/);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    },
  );
  it("alterna tema claro, escuro e sistema", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    for (const [label, value] of [
      ["Escuro", "dark"],
      ["Claro", "light"],
      ["Sistema", "system"],
    ]) {
      await user.click(screen.getByRole("button", { name: "Escolher tema" }));
      await user.click(screen.getByRole("menuitemradio", { name: label }));
      await waitFor(() => expect(localStorage.getItem("theme")).toBe(value));
    }
  });
  it("avisos: estado vazio retornado pela API, sem itens fictícios", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    await user.click(await screen.findByRole("button", { name: "Avisos: 0 não vistos" }));
    expect(await screen.findByText("Nenhum aviso nesta unidade.")).toBeVisible();
    expect(screen.queryByText(/Lotes próximos do vencimento|Sua agenda de hoje/)).not.toBeInTheDocument();
  });
  it("menu sem contadores fixos (o antigo “24” de Agendamentos)", () => {
    render(<Shell />);
    const menu = within(screen.getByRole("navigation", { name: "Navegação principal" }));
    expect(menu.getByRole("link", { name: "Agendamentos" })).not.toHaveTextContent(/\d/);
  });
  it("avatar com as iniciais do usuário da sessão", () => {
    const { container } = render(
      <ThemeProvider attribute="class" defaultTheme="light">
        <TooltipProvider>
          <AppShell
            defaultOpen
            session={{
              ...getMockSession("recepcao"),
              user: { ...getMockSession("recepcao").user, name: "Luis Thiago Leão Amorim" },
            }}
          >
            <h1>Conteúdo demo</h1>
          </AppShell>
        </TooltipProvider>
      </ThemeProvider>,
    );
    expect(container.querySelector('[data-slot="avatar-fallback"]')).toHaveTextContent(/^LA$/);
  });
});
