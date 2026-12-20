// O catálogo novo (ADR-0060): a porta de entrada, a lista, os indicadores, os modos, as permissões e a falha parcial.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { catalogUnits } from "@/features/catalog/workspace/units";
import { getMockSession } from "@/mocks/session";
import { catalogMockControls } from "@/mocks/supplies/catalog-workspace";
import { getSuppliesStore, supplyId } from "@/mocks/supplies/store";
import { installBrowserMocks } from "../browser-mocks";
import { selectRecordAction } from "../components/record-action-test-utils";
import { openCatalog, resetCatalog } from "./support";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.unstubAllEnvs();
  resetCatalog();
});

const count = () => document.querySelector("[data-catalog-count]")!.textContent;
const listed = async (text: string) => waitFor(() => expect(count()).toBe(text));
const indicators = async () => within(await screen.findByRole("region", { name: "Indicadores do catálogo" }));
const search = (name: string) => screen.findByRole("button", { name, exact: true } as never);

describe("qual catálogo abre", () => {
  it("a variável liga por unidade, só entre as unidades da pessoa; vazia, vale o anterior", () => {
    const session = getMockSession("admin");
    const [first] = session.units;
    expect(catalogUnits(session)).toEqual([]);
    vi.stubEnv("CATALOG_WORKSPACE_UNITS", ` ${first!.id} , 00000000-0000-4000-8000-000000000000`);
    expect(catalogUnits(session)).toEqual([first!.id]);
    vi.stubEnv("CATALOG_WORKSPACE_UNITS", "*");
    expect(catalogUnits(session)).toEqual(session.units.map((u) => u.id));
  });

  it("na unidade desligada, a tela é a anterior e nada fala do catálogo novo", async () => {
    openCatalog("", { units: [] });
    expect(await screen.findByRole("tab", { name: "Apresentações" })).toBeVisible();
    expect(screen.queryByText("Usar o catálogo novo")).toBeNull();
    expect(document.querySelector("[data-catalog-workspace]")).toBeNull();
  });

  it("a pessoa volta ao anterior e retorna ao novo, e a escolha fica no navegador", async () => {
    const user = userEvent.setup();
    const { unmount } = openCatalog();
    await listed("3 vacinas");
    await user.click(screen.getByRole("button", { name: "Opções do catálogo" }));
    await user.click(await screen.findByRole("menuitem", { name: "Usar o catálogo anterior" }));
    expect(await screen.findByRole("tab", { name: "Apresentações" })).toBeVisible();
    unmount();
    openCatalog();
    await user.click(await screen.findByRole("button", { name: "Usar o catálogo novo" }));
    await listed("3 vacinas");
  });

  it("quem só vende não tem o anterior: com a unidade desligada, a tela diz que falta acesso", async () => {
    openCatalog("", { profile: "recepcao", units: [] });
    expect(await screen.findByText("Você não tem acesso a esta área")).toBeVisible();
  });
});

describe("lista e indicadores", () => {
  it("cada indicador abre a lista com o mesmo número", async () => {
    const user = userEvent.setup();
    openCatalog("?situacao=todas");
    await listed("6 vacinas");
    const labels = Object.keys(C.CATALOG_INDICATOR_FILTERS).length;
    const cards = (await indicators()).getAllByRole("button");
    expect(cards).toHaveLength(labels);
    for (const card of cards) {
      const value = Number(card.textContent!.match(/^\d+/)![0]);
      await user.click(card);
      await waitFor(() => expect(count()).toBe(value === 1 ? "1 vacina" : `${value} vacinas`));
      expect(card).toHaveAttribute("aria-pressed", "true");
    }
  });

  it("separa quem não tem apresentação de quem só tem desativadas", async () => {
    const session = getMockSession("admin");
    const db = getSuppliesStore(session);
    for (const p of db.products.filter((p) => p.vaccineId === supplyId(1))) p.status = "inactive";
    db.products = db.products.filter((p) => p.vaccineId !== supplyId(2));
    openCatalog();
    await listed("3 vacinas");
    expect((await indicators()).getByRole("button", { name: /Sem apresentação ativa/ })).toHaveAccessibleName(
      /^2.*1 sem nenhuma · 1 com todas desativadas/,
    );
    const row = (await search("Influenza sintética")).closest("li")!;
    expect(row).toHaveTextContent(/desativada/i);
    expect((await search("Hepatite B sintética")).closest("li")).toHaveTextContent(/Nenhuma apresentação/);
  });

  it("busca pela sigla, pelo fabricante e pelo código, e explica por que achou", async () => {
    const user = userEvent.setup();
    openCatalog();
    await listed("3 vacinas");
    const box = screen.getByRole("searchbox", { name: "Buscar no catálogo" });
    await user.type(box, "hb{Enter}");
    await listed("1 vacina");
    expect(await search("Hepatite B sintética")).toBeVisible();
    await user.clear(box);
    await user.type(box, "7891234567895{Enter}");
    await listed("1 vacina");
    expect((await search("Influenza sintética")).closest("li")).toHaveTextContent("GTIN: 7891234567895");
    await user.clear(box);
    await user.type(box, "não existe{Enter}");
    expect(await screen.findByText("Nada encontrado com esta busca")).toBeVisible();
    await user.click(screen.getAllByRole("button", { name: "Limpar filtros" })[0]!);
    await listed("3 vacinas");
  });

  it("uma parte fora do ar não vira zero nem esconde o resto", async () => {
    catalogMockControls.failing = ["stock"];
    openCatalog();
    await listed("3 vacinas");
    expect(screen.getByText(/Dados indisponíveis agora: Estoque/)).toBeVisible();
    const row = (await search("Influenza sintética")).closest("li")!;
    expect(row).toHaveTextContent("Dados indisponíveis");
    expect(row).not.toHaveTextContent("Sem doses livres");
    expect((await indicators()).getByRole("button", { name: /Com estoque disponível/ })).not.toHaveTextContent(/\d/);
  });

  it("filtro que depende da parte fora do ar diz isso, em vez de mostrar lista vazia", async () => {
    catalogMockControls.failing = ["stock"];
    openCatalog("?estoque=disponivel");
    expect(await screen.findByText("Não foi possível aplicar este filtro agora")).toBeVisible();
    expect(screen.queryByText("Nada encontrado com esta busca")).toBeNull();
  });
});

describe("modos e permissões", () => {
  it("no Atendimento somem os indicadores, o cadastro e as abas da Gestão", async () => {
    const user = userEvent.setup();
    openCatalog();
    await listed("3 vacinas");
    expect(screen.getByRole("button", { name: "Nova vacina" })).toBeVisible();
    await user.click(screen.getByRole("radio", { name: "Atendimento" }));
    await listed("3 vacinas");
    expect(screen.queryByRole("region", { name: "Indicadores do catálogo" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Nova vacina" })).toBeNull();
    expect(window.location.search).toBe("?modo=atendimento");
    await user.click(await search("Influenza sintética"));
    const sheet = within(await screen.findByRole("dialog", { name: "Influenza sintética" }));
    expect((await sheet.findAllByRole("tab")).map((t) => t.textContent)).toEqual([
      "Geral",
      "Clínica",
      "Estoque",
      "Comercial",
    ]);
  });

  it("quem só vende entra direto no Atendimento, sem como trocar", async () => {
    openCatalog("?modo=gestao&integracao=pendente", { profile: "recepcao" });
    await listed("3 vacinas");
    expect(screen.queryByRole("radiogroup", { name: "Modo" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Opções do catálogo" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^(Nova vacina|Editar)/ })).toBeNull();
  });

  it("quem só lê vê a Gestão sem nenhum botão de cadastro", async () => {
    openCatalog(`?ficha=${supplyId(1)}`, { profile: "gerente" });
    const sheet = within(await screen.findByRole("dialog", { name: "Influenza sintética" }));
    expect(await sheet.findByText("Apresentação sintética 1")).toBeVisible();
    expect(sheet.queryByRole("button", { name: /^Ações:/ })).toBeNull();
    expect(sheet.queryByRole("tab", { name: "Histórico" })).toBeNull();
    expect(screen.queryByText("Nova vacina")).toBeNull();
  });
});

describe("endereços e cadastro", () => {
  it("os endereços antigos das abas continuam valendo", async () => {
    const { unmount } = openCatalog("?aba=apresentacoes");
    await listed("5 apresentações");
    expect(screen.getByRole("radio", { name: "Todas as apresentações" })).toBeChecked();
    unmount();
    openCatalog("?aba=insumos");
    expect(await screen.findByRole("heading", { name: "Seringa descartável 3 mL sintética" })).toBeVisible();
  });

  it("desativa e reativa vacina e apresentação pela ficha, sem apagar nada", async () => {
    const user = userEvent.setup();
    const db = getSuppliesStore(getMockSession("admin"));
    const [vaccines, products] = [db.vaccines.length, db.products.length];
    openCatalog(`?situacao=todas&ficha=${supplyId(1)}`);
    const sheet = within(await screen.findByRole("dialog", { name: "Influenza sintética" }));
    await sheet.findByText("Apresentação sintética 4");

    await selectRecordAction("Excluir", "Ações: Apresentação sintética 4");
    await user.click(await screen.findByRole("button", { name: "Confirmar exclusão" }));
    await waitFor(() => expect(db.products.find((p) => p.id === supplyId(104))!.status).toBe("inactive"));
    await user.click(await sheet.findByRole("button", { name: /^Reativar/ }));
    await user.click(
      within(await screen.findByRole("dialog", { name: "Reativar apresentação" })).getByRole("button", {
        name: "Reativar",
      }),
    );
    await waitFor(() => expect(db.products.find((p) => p.id === supplyId(104))!.status).toBe("active"));

    await sheet.findByText("Apresentação sintética 4");
    await selectRecordAction("Excluir", "Ações: Influenza sintética");
    await user.click(await screen.findByRole("button", { name: "Confirmar exclusão" }));
    await waitFor(() => expect(db.vaccines[0]!.status).toBe("inactive"));
    expect([db.vaccines.length, db.products.length]).toEqual([vaccines, products]);
  });
});
