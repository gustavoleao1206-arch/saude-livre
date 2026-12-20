// Os defeitos achados na revisão da T-0097 (`.ai/reports/T-0097-review.md`), um teste por defeito.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PricesPage } from "@/features/sales/prices";
import { SessionProvider } from "@/lib/session/session-provider";
import { commerceId as cid, getCommerceStore } from "@/mocks/commerce/store";
import { getMockSession } from "@/mocks/session";
import { catalogMockControls, catalogState, createCatalogWorkspaceMock } from "@/mocks/supplies/catalog-workspace";
import { getSuppliesStore, supplyId } from "@/mocks/supplies/store";
import { installBrowserMocks } from "../browser-mocks";
import { openCatalog, resetCatalog } from "./support";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
beforeAll(installBrowserMocks);
beforeEach(resetCatalog);

const admin = () => getMockSession("admin");
const contract = cid(1011); // ativo em Ponta Verde, só com a vacina 1
const openSheet = async (search = "", profile: "admin" | "recepcao" = "admin") => {
  openCatalog(`?ficha=${supplyId(1)}${search}`, { profile });
  return within(await screen.findByRole("dialog", { name: "Influenza sintética" }));
};
const count = () => document.querySelector("[data-catalog-count]")!.textContent;
const row = async (name: string) => (await screen.findByRole("button", { name })).closest("li")!;
const params = (link: HTMLElement) => new URL(link.getAttribute("href")!, "http://localhost").searchParams;

describe("atalho para outra unidade", () => {
  it("todo link da ficha diz que veio do catálogo e de qual unidade", async () => {
    const user = userEvent.setup();
    const sheet = await openSheet("&secao=comercial");
    const other = admin().units.find((u) => u.name === "Arapiraca")!;
    const price = params(await sheet.findByRole("link", { name: "Atualizar o preço em Arapiraca" }));
    expect(Object.fromEntries(price)).toEqual({ vacina: supplyId(1), unidade: other.id, de: "catalogo" });
    await user.click(sheet.getByRole("tab", { name: "Estoque" }));
    const links = [
      ...(await sheet.findAllByRole("link", { name: "Abrir no estoque" })),
      ...sheet.getAllByRole("link", { name: /^Lote / }),
    ];
    for (const link of links) expect(params(link).get("de")).toBe("catalogo");
  });

  it("“Atualizar preço” de outra unidade não abre o preço desta", async () => {
    const other = admin().units.find((u) => u.name === "Arapiraca")!;
    window.history.replaceState(null, "", `/vendas/precos?vacina=${supplyId(1)}&unidade=${other.id}&de=catalogo`);
    render(
      <SessionProvider session={admin()}>
        <PricesPage />
      </SessionProvider>,
    );
    expect(await screen.findByText(/Este atalho é de Arapiraca\. Nada foi preenchido/)).toBeVisible();
    await screen.findByRole("button", { name: "Novo preço" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("o novo preço mostra de onde vem o atual e até onde vale o novo", async () => {
    const user = userEvent.setup();
    const store = getCommerceStore(admin());
    const base = store.prices[0]!;
    store.prices.push({
      ...base,
      id: cid(9001),
      unitId: null,
      itemKind: "vaccine",
      itemId: supplyId(1),
      price: "150.00",
      validFrom: "2026-01-01T00:00:00.000Z",
      cancelled: null,
    });
    store.prices = store.prices.filter((p) => p.itemId !== supplyId(1) || p.id === cid(9001));
    window.history.replaceState(
      null,
      "",
      `/vendas/precos?vacina=${supplyId(1)}&unidade=${admin().activeUnitId}&de=catalogo`,
    );
    render(
      <SessionProvider session={admin()}>
        <PricesPage />
      </SessionProvider>,
    );
    const form = within(await screen.findByRole("dialog", { name: "Novo preço" }));
    const note = await form.findByText(/Hoje em Ponta Verde/);
    expect(note).toHaveTextContent(/150,00, preço da rede/);
    await user.selectOptions(form.getByLabelText("Origem do preço"), "network");
    expect(note).toHaveTextContent(/para toda a rede\. Unidade com preço próprio continua com o dela/);
    expect(note).not.toHaveAttribute("aria-live");
  });
});

describe("preço de contrato", () => {
  it("quem não está no contrato aparece como “Fora do contrato”, e a venda não fica bloqueada", async () => {
    const user = userEvent.setup();
    openCatalog(`?contrato=${contract}`);
    expect(await row("Influenza sintética")).toHaveTextContent(/Preço no contrato: R\$\s*90,00/);
    const outside = await row("Hepatite B sintética");
    expect(outside).toHaveTextContent("Fora do contrato");
    expect(outside).not.toHaveTextContent("Sem preço definido");
    expect(await screen.findByRole("button", { name: /^Tirar o filtro Contrato: Aurora Exemplo/ })).toBeVisible();
    const indicators = within(await screen.findByRole("region", { name: "Indicadores do catálogo" }));
    expect(await indicators.findByRole("button", { name: /Fora do contrato/ })).toHaveTextContent(/^2/);
    await user.click(within(outside).getByRole("button", { name: "Ações: Hepatite B sintética" }));
    expect(await screen.findByRole("menuitem", { name: "Realizar venda" })).toHaveAttribute("href");
  });

  it("trocar de unidade tira o contrato, e o painel continua aberto", async () => {
    const user = userEvent.setup();
    openCatalog(`?contrato=${contract}&estoque=sem`);
    await user.click(await screen.findByRole("button", { name: /Mais filtros/ }));
    const panel = within(await screen.findByRole("dialog", { name: "Filtros" }));
    const unit = panel.getByLabelText(/^Unidade/);
    const other = admin().units.find((u) => u.name === "Arapiraca")!;
    await user.selectOptions(unit, other.id);
    expect(unit).toHaveFocus();
    expect(unit).toBeInTheDocument();
    const search = new URLSearchParams(window.location.search);
    expect([search.get("unidade"), search.get("contrato"), search.get("estoque")]).toEqual([other.id, null, "sem"]);
  });

  it("um endereço com contrato de outra unidade explica e oferece a saída", async () => {
    const user = userEvent.setup();
    const other = admin().units.find((u) => u.name === "Arapiraca")!;
    openCatalog(`?contrato=${contract}&unidade=${other.id}`);
    expect(await screen.findByText("Este contrato não está em vigor nesta unidade")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Ver o preço da unidade" }));
    await waitFor(() => expect(count()).toBe("3 vacinas"));
  });

  it("a empresa e o preço combinado só saem na Gestão", async () => {
    const api = createCatalogWorkspaceMock(admin());
    const context = { unitId: admin().activeUnitId! };
    const management = await api.commercial(supplyId(1), { ...context, mode: "management" });
    const attendance = await api.commercial(supplyId(1), { ...context, mode: "attendance" });
    expect(management.contracts).toHaveLength(1);
    expect(attendance).toMatchObject({ contracts: null, sources: { contracts: "restricted", costs: "restricted" } });
    expect(JSON.stringify(attendance)).not.toContain("Aurora");
  });
});

describe("avisos e pendências da ficha", () => {
  it("o resultado aparece dentro da ficha aberta, e sai quando outra coisa começa", async () => {
    const user = userEvent.setup();
    const sheet = await openSheet();
    await user.click(await sheet.findByRole("button", { name: "Editar nomes" }));
    const form = within(await screen.findByRole("dialog", { name: "Nomes alternativos" }));
    await user.click(form.getByRole("button", { name: "Incluir nome" }));
    fireEvent.change(form.getByLabelText("Nome 1"), { target: { value: "Gripe sintética" } });
    await user.click(form.getByRole("button", { name: "Salvar" }));
    expect(await sheet.findByText("Nomes alternativos atualizados.")).toHaveAttribute("role", "status");
    await user.click(sheet.getByRole("button", { name: "Editar nomes" }));
    await waitFor(() => expect(screen.queryByText("Nomes alternativos atualizados.")).toBeNull());
  });

  it("Integrações junta o que falta no cadastro, e só mostra tudo certo quando nada falta", async () => {
    const db = getSuppliesStore(admin());
    db.vaccines[0]!.sipniCode = "33";
    db.products = db.products.filter((p) => p.vaccineId !== supplyId(1));
    const sheet = await openSheet("&secao=integracoes");
    const missing = await sheet.findByRole("region", { name: "O que falta no cadastro" });
    expect(missing).toHaveTextContent("Nenhuma apresentação cadastrada");
    expect(missing).not.toHaveTextContent("Nada falta");
    await userEvent.click(within(missing).getByRole("button", { name: "Cadastrar" }));
    expect(await screen.findByRole("dialog", { name: "Nova apresentação" })).toBeVisible();
  });

  it("o NCM que falta abre o cadastro já no campo fiscal", async () => {
    const sheet = await openSheet("&secao=integracoes");
    const missing = await sheet.findByRole("region", { name: "O que falta no cadastro" });
    const line = within(missing)
      .getAllByRole("listitem")
      .find((i) => i.textContent!.includes("Falta o NCM em Apresentação sintética 1"))!;
    await userEvent.click(within(line).getByRole("button", { name: "Corrigir" }));
    const form = within(await screen.findByRole("dialog", { name: "Editar apresentação" }));
    await waitFor(() => expect(form.getByLabelText(/^NCM/)).toHaveFocus());
  });

  it("custo, pacotes ou contratos fora do ar são ditos, e o preço continua na tela", async () => {
    catalogMockControls.failingParts = ["costs", "packages", "contracts"];
    const sheet = await openSheet("&secao=comercial");
    expect(await sheet.findByText("O custo e a margem não responderam agora.")).toBeVisible();
    expect(sheet.getByText("Os pacotes não responderam agora.")).toBeVisible();
    expect(sheet.getByText("Os contratos não responderam agora.")).toBeVisible();
    expect(sheet.getAllByText(/R\$/).length).toBeGreaterThan(0);
    expect(sheet.queryByText("Sem custo conhecido")).toBeNull();
  });
});

describe("comparação", () => {
  it("“varia por apresentação” dos dois lados não é diferença, e a nota do preço aparece", async () => {
    openCatalog(`?itens=v.${supplyId(1)},v.${supplyId(2)}&comparar=1`);
    const dialog = within(await screen.findByRole("dialog", { name: "Comparação" }));
    const table = within(await dialog.findByRole("table"));
    const line = (name: RegExp) => table.getByRole("rowheader", { name }).closest("tr")!;
    expect(line(/^Fabricante/)).toHaveTextContent(/Varia por apresentação.*Varia por apresentação/);
    expect(line(/^Fabricante/)).not.toHaveTextContent("Diferente");
    expect(line(/^Vacina/)).toHaveTextContent("Diferente");
    expect(line(/^Preço em Ponta Verde/)).toHaveTextContent("Preço da vacina, vale para todas as apresentações.");
  });
});

describe("pesquisa e endereço", () => {
  it("o texto que ainda ia ser pesquisado não volta depois de abrir um indicador", async () => {
    const user = userEvent.setup();
    openCatalog();
    await waitFor(() => expect(count()).toBe("3 vacinas"));
    const card = await screen.findByRole("button", { name: /Vacinas cadastradas/ });
    await user.type(screen.getByRole("searchbox", { name: "Buscar no catálogo" }), "zzz");
    await user.click(card);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.getByRole("searchbox", { name: "Buscar no catálogo" })).toHaveValue("");
    expect(count()).toBe("3 vacinas");
  });

  it("com erro, os indicadores não ficam carregando para sempre", async () => {
    const other = admin().units.find((u) => u.name === "Arapiraca")!;
    openCatalog(`?contrato=${contract}&unidade=${other.id}`);
    await screen.findByText("Este contrato não está em vigor nesta unidade");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Indicadores do catálogo" })).toBeNull());
  });

  it("quem só vende não abre os insumos nem o filtro de apresentações desativadas pelo endereço", async () => {
    const { unmount } = openCatalog("?aba=insumos", { profile: "recepcao" });
    await waitFor(() => expect(count()).toBe("3 vacinas"));
    unmount();
    openCatalog("?apresentacao=desativadas", { profile: "recepcao" });
    await waitFor(() => expect(count()).toBe("3 vacinas"));
    expect(screen.queryByRole("list", { name: "Filtros ligados" })).toBeNull();
  });

  it("com uma unidade só, não oferece procurar em outra", async () => {
    openCatalog("?modo=atendimento", { profile: "gerente" });
    await screen.findByRole("button", { name: "Com doses disponíveis" });
    expect(screen.queryByRole("button", { name: "Só em outra unidade" })).toBeNull();
  });

  it("a apresentação escolhida segue para a venda e a agenda", async () => {
    const user = userEvent.setup();
    const sheet = await openSheet(`&item=${supplyId(104)}&modo=atendimento`);
    const sale = params(await sheet.findByRole("link", { name: /^Realizar venda/ }));
    expect([sale.get("vacina"), sale.get("apresentacao")]).toEqual([supplyId(1), supplyId(104)]);
    await user.selectOptions(sheet.getByRole("combobox", { name: "Apresentação" }), "");
    await waitFor(() =>
      expect(params(sheet.getByRole("link", { name: /^Realizar venda/ })).get("apresentacao")).toBeNull(),
    );
  });

  it("no Atendimento, o nome alternativo chega sem quem cadastrou", async () => {
    const api = createCatalogWorkspaceMock(admin());
    const unitId = admin().activeUnitId!;
    const { row: vaccine } = await api.detail(supplyId(1), { unitId, mode: "management" });
    await api.updateAliases(supplyId(1), { version: vaccine.version, aliases: [{ alias: "Gripe", kind: "popular" }] });
    expect((await api.detail(supplyId(1), { unitId, mode: "management" })).aliases[0]!.created).not.toBeNull();
    expect((await api.detail(supplyId(1), { unitId, mode: "attendance" })).aliases).toEqual([
      { alias: "Gripe", kind: "popular", created: null },
    ]);
    expect(JSON.stringify(catalogState(admin()).history[0]!.changes)).toContain("Gripe (nome popular)");
  });
});
