import { beforeEach, expect, it, vi } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { PermissionCode } from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { visibleNavigation } from "@/config/navigation";
import { PackagesPage } from "@/features/packages/shared";
import { PackageListPage } from "@/features/packages/catalog";
import { PackageDemandPage } from "@/features/packages/reports";

const mocks = vi.hoisted(() => ({
  pathname: "/pacotes",
  router: { replace: vi.fn() },
  list: vi.fn(),
  demand: vi.fn(),
}));
vi.mock("next/navigation", () => ({ usePathname: () => mocks.pathname, useRouter: () => mocks.router }));
vi.mock("@/features/packages/data", () => ({
  createPackagesData: () => ({ list: mocks.list, demand: mocks.demand }),
}));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.pathname = "/pacotes";
  mocks.list.mockResolvedValue({ items: [], nextCursor: null });
  mocks.demand.mockResolvedValue({ items: [] });
});
function mount(node: ReactNode, permissions: PermissionCode[]) {
  return render(
    <SessionProvider session={{ ...getMockSession(), permissions, networkPermissions: [] }}>{node}</SessionProvider>,
  );
}
const shortcut = "Relatórios dos pacotes em Gestão › Relatórios";

it.each(["packages.read", "stock.read", "sales.read", "reports.read"] as const)(
  "menu mostra Pacotes com %s isolado, sem entradas antigas",
  (permission) => {
    const items = visibleNavigation([permission]).flatMap((group) => group.items);
    expect(items.find((item) => item.id === "packages")?.href).toBe("/pacotes");
    expect(items.some((item) => ["/pacotes/demanda", "/pacotes/relatorios"].includes(item.href))).toBe(false);
  },
);
it("menu oculta Pacotes sem nenhuma permissão de leitura", () => {
  expect(
    visibleNavigation([])
      .flatMap((group) => group.items)
      .some((item) => item.id === "packages"),
  ).toBe(false);
});
it.each([
  ["/pacotes", "Catálogo"],
  ["/pacotes/termo", "Termo do pacote"],
  ["/pacotes/relatorios", "Relatórios"],
  ["/pacotes/demanda", "Demanda para compras"],
])("destaca apenas a aba de %s, com links acessíveis por teclado", async (pathname, label) => {
  mocks.pathname = pathname;
  mount(
    <PackagesPage title="Pacotes">
      <p>Conteúdo</p>
    </PackagesPage>,
    ["packages.read", "reports.read"],
  );
  const nav = within(screen.getByRole("navigation", { name: "Pacotes" }));
  const links = nav.getAllByRole("link");
  expect(links.map((link) => link.textContent)).toEqual([
    "Catálogo",
    "Termo do pacote",
    "Relatórios",
    "Demanda para compras",
  ]);
  expect(nav.getByRole("link", { name: label })).toHaveAttribute("aria-current", "page");
  expect(links.filter((link) => link.hasAttribute("aria-current"))).toHaveLength(1);
  expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  const user = userEvent.setup();
  for (const link of links) {
    await user.tab();
    expect(link).toHaveFocus();
  }
  expect(screen.queryByRole("link", { name: shortcut })).not.toBeInTheDocument();
});
it("packages.read isolado mostra catálogo e termo, sem demanda nem atalho de relatório", () => {
  mount(
    <PackagesPage title="Pacotes">
      <p>Conteúdo</p>
    </PackagesPage>,
    ["packages.read"],
  );
  const nav = within(screen.getByRole("navigation", { name: "Pacotes" }));
  expect(nav.getAllByRole("link").map((link) => link.textContent)).toEqual(["Catálogo", "Termo do pacote"]);
  expect(screen.queryByRole("link", { name: shortcut })).not.toBeInTheDocument();
});
it.each(["stock.read", "sales.read", "reports.read"] as const)(
  "Demanda com %s isolado mantém a moldura e mostra apenas sua aba ativa",
  async (permission) => {
    mocks.pathname = "/pacotes/demanda";
    mount(<PackageDemandPage />, [permission]);
    expect(screen.getByRole("heading", { name: "Pacotes", level: 1 })).toBeVisible();
    const nav = within(screen.getByRole("navigation", { name: "Pacotes" }));
    expect(nav.getAllByRole("link")).toHaveLength(permission === "stock.read" ? 1 : 2);
    expect(nav.getByRole("link", { name: "Demanda para compras" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("link", { name: shortcut })).not.toBeInTheDocument();
    await screen.findByText("Nenhuma demanda para os filtros.");
    expect(mocks.list).not.toHaveBeenCalled();
  },
);
it.each(["aplicador", "financeiro"] as const)(
  "%s entra em Pacotes e segue para a primeira aba permitida sem carregar catálogo",
  async (profile) => {
    const session = getMockSession(profile);
    expect(session.permissions).not.toContain("packages.read");
    render(
      <SessionProvider session={session}>
        <PackageListPage />
      </SessionProvider>,
    );
    await waitFor(() =>
      expect(mocks.router.replace).toHaveBeenCalledWith(
        profile === "financeiro" ? "/pacotes/relatorios" : "/pacotes/demanda",
      ),
    );
    expect(mocks.list).not.toHaveBeenCalled();
    expect(screen.queryByText("Você não tem acesso a esta área")).not.toBeInTheDocument();
    const nav = within(screen.getByRole("navigation", { name: "Pacotes" }));
    expect(nav.getAllByRole("link")).toHaveLength(profile === "financeiro" ? 2 : 1);
    expect(nav.getByRole("link", { name: "Demanda para compras" })).toHaveAttribute("href", "/pacotes/demanda");
  },
);
it("leitor do catálogo permanece em Pacotes", async () => {
  mount(<PackageListPage />, ["packages.read"]);
  await screen.findByText("Nenhum registro encontrado");
  expect(mocks.list).toHaveBeenCalled();
  expect(mocks.router.replace).not.toHaveBeenCalled();
});
it("sem leitura de catálogo nem demanda mantém o aviso de acesso", () => {
  mount(<PackageListPage />, []);
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(mocks.router.replace).not.toHaveBeenCalled();
  expect(mocks.list).not.toHaveBeenCalled();
});
it("packages.read não autoriza Demanda", () => {
  mocks.pathname = "/pacotes/demanda";
  mount(<PackageDemandPage />, ["packages.read"]);
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(mocks.demand).not.toHaveBeenCalled();
});

it.each(["sales.read", "reports.read"] as const)(
  "%s isolado prioriza Relatórios ao entrar em /pacotes",
  async (permission) => {
    mount(<PackageListPage />, [permission]);
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith("/pacotes/relatorios"));
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.demand).not.toHaveBeenCalled();
  },
);
it("permissão só de rede não libera abas na unidade ativa", () => {
  render(
    <SessionProvider
      session={{
        ...getMockSession(),
        permissions: [],
        networkPermissions: ["reports.read", "stock.read", "packages.read"],
      }}
    >
      <PackageListPage />
    </SessionProvider>,
  );
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(mocks.router.replace).not.toHaveBeenCalled();
});
