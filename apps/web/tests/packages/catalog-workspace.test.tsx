import { beforeAll, beforeEach, describe, it, expect, vi } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { SessionContext } from "@sl/contracts";
import { PackageProvider } from "@/features/packages/rollout";
import { PackageListPage } from "@/features/packages/catalog";
import { PackageTermsPage } from "@/features/packages/terms";
import { SessionProvider } from "@/lib/session/session-provider";
import { installBrowserMocks } from "../browser-mocks";
import { admin, reset, reception } from "../commerce/fixtures";
import { setupPackage } from "./fixtures";
import { catalogFixture, packageFixture } from "./catalog-fixture";

const state = vi.hoisted(() => ({
  path: "/pacotes",
  failDraft: false,
  problem: false,
  custom: false,
  offers: vi.fn(),
  list: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => state.path,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/features/packages/data", async () => {
  const { createPackagesMock } = await import("@/mocks/packages/data");
  return {
    createPackagesData: (session: SessionContext) => {
      const api = createPackagesMock(session);
      return {
        ...api,
        draftTerm: (input: { body: string }) =>
          state.failDraft ? Promise.reject(new Error("Sem conexão")) : api.draftTerm(input),
        offers: (id: string) => (state.custom ? state.offers(id) : api.offers(id)),
        list: (q: Parameters<typeof api.list>[0]) =>
          state.custom ? state.list(q) : state.problem ? Promise.reject(new Error("Sem conexão")) : api.list(q),
      };
    },
  };
});
beforeAll(installBrowserMocks);
beforeEach(() => {
  reset();
  vi.clearAllMocks();
  state.path = "/pacotes";
  state.failDraft = false;
  state.problem = false;
  state.custom = false;
  sessionStorage.clear();
});
function mount(children: ReactNode, session = admin()) {
  return render(
    <SessionProvider session={session}>
      <PackageProvider units={[session.activeUnitId!]}>{children}</PackageProvider>
    </SessionProvider>,
  );
}
describe("Central de pacotes ativa", () => {
  it("distingue serviço indisponível, catálogo vazio e falta de termo e permite nova tentativa", async () => {
    const user = userEvent.setup();
    state.problem = true;
    mount(<PackageListPage />);
    expect(await screen.findByText(/Não foi possível carregar o catálogo/)).toBeVisible();
    expect(screen.queryByText("Monte seu primeiro pacote")).toBeNull();
    state.problem = false;
    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Monte seu primeiro pacote")).toBeVisible();
    expect(screen.getByRole("link", { name: "Abrir termo" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Criar pacote" })).toHaveAttribute("href", "/pacotes/novo");
  });
  it("oculta comandos restritos na recepção e preserva o acesso aos contratos", async () => {
    await setupPackage(false);
    mount(<PackageListPage />, reception());
    await screen.findByRole("button", { name: "Pacote sintético" });
    expect(screen.getByRole("link", { name: "Pacotes vendidos" })).toBeVisible();
    expect(screen.getByText("Termo sem publicação")).toBeVisible();
    expect(screen.getByText(/o administrador precisa publicar/)).toBeVisible();
    expect(screen.queryByRole("link", { name: /Novo pacote|Abrir termo|Vender pacote/ })).toBeNull();
  });
  it("não perde o texto após erro e impede a publicação sem confirmar a revisão", async () => {
    const user = userEvent.setup();
    state.path = "/pacotes/termo";
    state.failDraft = true;
    mount(<PackageTermsPage />);
    await user.click(await screen.findByRole("button", { name: "Novo rascunho" }));
    const dialog = within(screen.getByRole("dialog"));
    const input = dialog.getByRole("textbox", { name: /Texto do termo/ });
    const value = "Conteúdo ilustrativo para testar a revisão jurídica.";
    await user.type(input, value);
    const save = dialog.getByRole("button", { name: "Salvar rascunho" });
    await user.click(save);
    expect(await dialog.findByRole("alert")).toBeVisible();
    expect(input).toHaveValue(value);
    state.failDraft = false;
    await user.click(save);
    // Salvar não publica: o aviso e a faixa dizem o que falta.
    expect(await screen.findByText(/Rascunho da versão 1 salvo\. Ele ainda não vale/)).toBeVisible();
    expect(screen.getByText(/A versão 1 está em rascunho e ainda não vale/)).toBeVisible();
    await user.click(await screen.findByRole("button", { name: "Publicar versão 1" }));
    const publish = within(screen.getByRole("dialog"));
    const confirm = publish.getByRole("button", { name: "Confirmar publicação" });
    expect(publish.getByRole("region", { name: "Texto da versão 1" })).toHaveTextContent(value);
    expect(confirm).toBeDisabled();
    expect(publish.getByText(/Marque a conferência para liberar/)).toBeVisible();
    await user.click(publish.getByRole("checkbox", { name: /revisão jurídica/ }));
    expect(publish.queryByText(/Marque a conferência para liberar/)).toBeNull();
    await user.click(confirm);
    await screen.findByRole("heading", { name: /Versão 1 · Publicado · Atual/ });
    expect(screen.getByText(value)).toBeVisible();
  });
  it("reúne páginas sem consulta de preço por modelo e cruza os filtros de idade e estoque", async () => {
    const user = userEvent.setup();
    state.custom = true;
    const many = Array.from({ length: 105 }, (_, index) => packageFixture(index, "Exemplo " + index));
    many.at(-1)!.ageFromMonths = 1;
    state.list.mockImplementation(async ({ cursor }) =>
      cursor ? { items: many.slice(100), nextCursor: null } : { items: many.slice(0, 100), nextCursor: "next" },
    );
    state.offers.mockImplementation(async (id: string) => catalogFixture(id, many));
    mount(<PackageListPage />);
    await screen.findByText("105 resultados");
    expect(state.list).toHaveBeenCalledTimes(2);
    expect(state.offers).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Filtros" }));
    await user.type(screen.getByLabelText("Idade em meses"), "0");
    await user.selectOptions(screen.getByLabelText("Condição comercial"), "today");
    expect(screen.getByText("104 resultados")).toBeVisible();
    await user.type(screen.getByLabelText(/Buscar pacote/), "exemplo 104");
    expect(screen.getByText("Nenhum pacote corresponde à busca")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Remover filtro 0 meses" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Exemplo 104" })).toBeVisible());
    expect(state.offers).toHaveBeenCalledTimes(1);
  });
});
