import { beforeAll, beforeEach, describe, it, expect, vi } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "next-themes";
import { TooltipProvider } from "@/components/ui/tooltip";
import { installBrowserMocks } from "../../../tests/browser-mocks";
import { AppShell } from "./app-shell";
const mock = vi.hoisted(() => ({ params: "", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(mock.params),
  useRouter: () => ({ push: mock.push }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  mock.params = "";
  document.cookie = "sidebar_state=; max-age=0; path=/";
  localStorage.clear();
});
function Shell({ defaultOpen = true }: { defaultOpen?: boolean }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="light">
      <TooltipProvider>
        <AppShell defaultOpen={defaultOpen}>
          <h1>Conteúdo demo</h1>
        </AppShell>
      </TooltipProvider>
    </ThemeProvider>
  );
}
describe("App Shell", () => {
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
    mock.params = `profile=${profile}`;
    render(<Shell />);
    const menu = within(screen.getByRole("navigation", { name: "Navegação principal" }));
    expect(!!menu.queryByRole("link", { name: "Pacientes" })).toBe(patients);
    expect(!!menu.queryByRole("link", { name: "Estoque de vacinas" })).toBe(stock);
    if (profile === "admin") expect(menu.getByRole("button", { name: "CRM" })).toHaveAttribute("aria-disabled", "true");
  });
  it("busca e troca a unidade ativa", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    await user.click(screen.getByRole("combobox", { name: "Unidade ativa: Ponta Verde" }));
    await user.type(screen.getByRole("combobox", { name: "Buscar unidade" }), "Recife");
    await user.click(screen.getByRole("option", { name: /Boa Viagem/ }));
    expect(screen.getByRole("combobox", { name: "Unidade ativa: Boa Viagem" })).toBeVisible();
  });
  it.each(["Control", "Meta"])("abre a pesquisa com %s+K e mascara os CPFs", async (modifier) => {
    const user = userEvent.setup();
    render(<Shell />);
    await user.keyboard(`{${modifier}>}k{/${modifier}}`);
    const dialog = await screen.findByRole("dialog", { name: "Pesquisa global" });
    expect(within(dialog).getByText("***.456.789-**")).toBeVisible();
    expect(dialog.textContent).not.toMatch(/\d{3}\.\d{3}\.\d{3}-\d{2}/);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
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
  it("marca notificações como lidas e mostra estado vazio", async () => {
    const user = userEvent.setup();
    render(<Shell />);
    await user.click(screen.getByRole("button", { name: "Notificações: 3 não lidas" }));
    await user.click(screen.getByRole("button", { name: "Marcar todas como lidas" }));
    expect(screen.getByText("Tudo em dia")).toBeVisible();
    expect(screen.getByRole("button", { name: "Notificações: 0 não lidas" })).toBeVisible();
  });
});
