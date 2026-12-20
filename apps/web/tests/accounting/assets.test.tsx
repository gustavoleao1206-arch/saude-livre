import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import * as facade from "@/features/accounting/data";
import { FixedAssetsPage } from "@/features/accounting/assets";
import { ClosingPage } from "@/features/accounting/closing";
import { manualExpenseCategories, otherExpenseCategories } from "@/features/finance/category-options";
import { saveFiscalFile } from "@/features/fiscal/data";
import { createAccountingMock, getAccountingStore, resetAccountingStore } from "@/mocks/accounting/data";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";
import { setup } from "../fiscal/fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/contabil/imobilizado",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/accounting/data", async () => {
  const { createAccountingMock } = await import("@/mocks/accounting/data");
  return { createAccountingData: vi.fn(createAccountingMock) };
});
vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
  saveFiscalFile: vi.fn(),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(facade.createAccountingData).mockImplementation(createAccountingMock);
  setup();
  resetAccountingStore();
});

// Massa fictícia (src/mocks/accounting/assets.ts): três bens da Matriz e uma compra de R$ 18.000,00 sem bem. O relógio está em
// novembro de 2026 e o Contábil começa em outubro. A Filial tem a raiz da Matriz.
const FILIAL = "11222333000262";
const session = (profile: "admin" | "financeiro" | "auditor" | "gerente" = "financeiro"): C.SessionContext => {
  const base = getMockSession(profile);
  return {
    ...base,
    units: base.units.map((u) => (u.legalEntityCnpj === "11222333000181" ? u : { ...u, legalEntityCnpj: FILIAL })),
  };
};
const mount = (page: React.ReactNode = <FixedAssetsPage />, who = session()) =>
  render(
    <SessionProvider session={who}>
      <main>{page}</main>
    </SessionProvider>,
  );
const pick = (label: string, option: string | RegExp, root: HTMLElement = document.body) => {
  const select = within(root).getByLabelText<HTMLSelectElement>(label);
  const found = [...select.options].find((o) => (typeof option === "string" ? o.text === option : option.test(o.text)));
  if (!found) throw new Error(`Falta a opção ${String(option)} em ${label}`);
  fireEvent.change(select, { target: { value: found.value } });
};
const fill = (root: HTMLElement, label: string, value: string) =>
  fireEvent.change(within(root).getByLabelText(label), { target: { value } });
const plain = (text: string | null) => text?.replaceAll("\u00a0", " ");
const totals = () => {
  const section = screen.getByRole("heading", { name: /^Bens em /, hidden: true }).closest("section")!;
  return [...section.querySelectorAll("dl dd")].map((dd) => plain(dd.textContent));
};
const open = async (name: string) => {
  await userEvent.click(await screen.findByRole("button", { name: `Ver ficha de ${name}` }));
  return screen.findByRole("dialog");
};

it("o Gerente não entra e nada é buscado", () => {
  const api = createAccountingMock(session("gerente"));
  const call = vi.spyOn(api, "fixedAssetOptions");
  vi.mocked(facade.createAccountingData).mockReturnValue(api);
  mount(<FixedAssetsPage />, session("gerente"));
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(call).not.toHaveBeenCalled();
});

it("mostra os bens do mês, os totais do filtro e o que ainda não deprecia", async () => {
  mount();
  // Câmara fria: 100 por mês; notebook: 50; gerador: parado. No segundo mês, 300 acumulados.
  await screen.findByText("0001 · Câmara fria vertical");
  expect(screen.getByRole("heading", { name: "Bens em novembro de 2026" })).toBeVisible();
  expect(totals()).toEqual(["R$ 39.000,00", "R$ 150,00", "R$ 300,00", "R$ 38.700,00"]);
  expect(screen.getByText("Ainda não entrou em uso", { selector: "td *" }).closest("tr")).toHaveTextContent(
    "0003 · Gerador a diesel",
  );
  pick("Mês", "outubro de 2026");
  await waitFor(() => expect(totals()).toEqual(["R$ 39.000,00", "R$ 150,00", "R$ 150,00", "R$ 38.850,00"]));
  pick("Situação", "Em uso");
  await waitFor(() => expect(totals()[0]).toBe("R$ 15.000,00"));
  pick("Tipo", "Computador");
  await waitFor(() => expect(totals()[0]).toBe("R$ 3.000,00"));
  pick("CNPJ", /^Filial/);
  await screen.findByText("Nenhum bem");
});

it("cadastra a compra em dois bens: o tipo traz o uso e a vida útil, e a compra sai da fila quando fecha", async () => {
  mount();
  await userEvent.click(await screen.findByRole("button", { name: "Cadastrar o bem de Refrigerador e nobreak" }));
  let dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText(/faltam R\$\s18\.000,00 a cadastrar/)).toBeVisible();
  expect(within(dialog).getByLabelText("Custo")).toHaveValue("18000,00");
  expect(within(dialog).getByLabelText("Data da compra")).toHaveValue("2026-10-02");

  // O equipamento da cadeia de frio preenche o resto.
  pick("Equipamento da cadeia de frio", "Geladeira 2 da sala de vacina", dialog);
  expect(within(dialog).getByLabelText("Nome do bem")).toHaveValue("Geladeira 2 da sala de vacina");
  expect(within(dialog).getByLabelText("Número de série")).toHaveValue("SN-0002");
  expect(within(dialog).getByLabelText("Tipo")).toHaveValue("cold_chain");
  expect(within(dialog).getByLabelText("Uso")).toHaveValue("service");
  expect(within(dialog).getByLabelText("Vida útil, em meses")).toHaveValue(120);
  fill(dialog, "Custo", "12.000,00");
  fill(dialog, "Início do uso", "2026-10-15");
  await userEvent.click(within(dialog).getByRole("button", { name: "Cadastrar o bem" }));
  expect(await screen.findByText("Bem cadastrado: 0004 · Geladeira 2 da sala de vacina.")).toBeVisible();

  await userEvent.click(await screen.findByRole("button", { name: "Cadastrar o bem de Refrigerador e nobreak" }));
  dialog = screen.getByRole("dialog");
  expect(within(dialog).getByLabelText("Custo")).toHaveValue("6000,00");
  // O equipamento já tem bem: não aparece de novo.
  expect(within(dialog).queryByLabelText("Equipamento da cadeia de frio")).not.toBeInTheDocument();
  fill(dialog, "Nome do bem", "Nobreak");
  pick("Tipo", "Gerador ou nobreak", dialog);
  fill(dialog, "Custo", "6.000,01");
  await userEvent.click(within(dialog).getByRole("button", { name: "Cadastrar o bem" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    C.problemCodeInfo("accounting.asset_purchase_exceeded").message,
  );
  fill(dialog, "Custo", "6.000,00");
  await userEvent.click(within(dialog).getByRole("button", { name: "Cadastrar o bem" }));
  expect(await screen.findByText("Bem cadastrado: 0005 · Nobreak.")).toBeVisible();
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Compras a cadastrar" })).not.toBeInTheDocument());
});

it("avisa quando a vida útil fica menor que a admitida, e o bem usado muda a sugestão", async () => {
  mount();
  const start = await screen.findByRole("button", { name: "Cadastrar bem que já era da empresa" });
  await waitFor(() => expect(start).toBeEnabled());
  await userEvent.click(start);
  const dialog = screen.getByRole("dialog");
  pick("Tipo", "Móveis", dialog);
  fill(dialog, "Custo", "1.000,00");
  expect(within(dialog).getByText("Vida útil admitida pela Receita: 10 anos (120 meses).")).toBeVisible();
  expect(within(dialog).getByText(/até R\$ 1\.200,00 pode ir direto para despesa/)).toBeVisible();
  fill(dialog, "Vida útil, em meses", "48");
  expect(within(dialog).getByText(/menor que a admitida pela Receita \(10 anos\)/)).toBeVisible();
  // Seis anos de uso antes da compra: vale a metade da vida (60 meses), maior que os 48 que restam.
  fill(dialog, "Data da compra", "2026-10-10");
  expect(within(dialog).getByText(/O Contábil já tinha começado nesta data/)).toBeVisible();
  fill(dialog, "Data da compra", "2026-01-10");
  expect(within(dialog).queryByText(/O Contábil já tinha começado/)).not.toBeInTheDocument();
  fill(dialog, "Primeiro uso", "2020-01-10");
  expect(
    within(dialog).getByText(/admitida pela Receita: 5 anos \(60 meses\), contado o uso desde 10\/01\/2020/),
  ).toBeVisible();
  await userEvent.click(within(dialog).getByRole("button", { name: "Usar 60 meses" }));
  expect(within(dialog).getByLabelText("Vida útil, em meses")).toHaveValue(60);
  expect(within(dialog).queryByText(/menor que a admitida/)).not.toBeInTheDocument();
  // Sem nome e sem unidade: o contrato aponta os campos, e nada é gravado.
  await userEvent.click(within(dialog).getByRole("button", { name: "Cadastrar o bem" }));
  expect(await within(dialog).findByText("Selecione a unidade")).toBeVisible();
  expect(getAccountingStore(session()).fixed.assets).toHaveLength(3);
});

it("a ficha muda de unidade, dá baixa e desfaz, e a lista acompanha", async () => {
  mount();
  const dialog = await open("0001 · Câmara fria vertical");
  expect(await within(dialog).findByText("10 anos (120 meses)")).toBeVisible();
  await userEvent.click(within(dialog).getByText("Depreciação de cada ano"));
  const years = within(dialog).getByRole("table");
  expect(plain(within(years).getByRole("row", { name: /^2026/ }).textContent)).toBe("2026R$ 300,00R$ 11.700,00");
  expect(within(years).getAllByRole("row")).toHaveLength(12);

  await userEvent.click(within(dialog).getByRole("button", { name: "Mudar de unidade" }));
  const destination = session().units.find((u) => u.legalEntityCnpj === FILIAL)!;
  pick("Unidade de destino", destination.name, dialog);
  fill(dialog, "Data da mudança", "2026-11-01");
  fill(dialog, "Motivo", "Sala nova da Filial");
  await userEvent.click(within(dialog).getByRole("button", { name: "Registrar a mudança" }));
  expect(await within(dialog).findByText("Mudança registrada.")).toBeVisible();
  expect(within(dialog).getByRole("region", { name: "Histórico do bem" })).toHaveTextContent("Sala nova da Filial");

  await userEvent.click(within(dialog).getByRole("button", { name: "Dar baixa" }));
  pick("O que aconteceu", "Venda", dialog);
  fill(dialog, "Data da baixa", "2026-10-20");
  fill(dialog, "Motivo", "Vendida");
  await userEvent.click(within(dialog).getByRole("button", { name: "Registrar a baixa" }));
  expect((await within(dialog).findAllByText(/posterior à última mudança de unidade/))[0]).toBeVisible();
  fill(dialog, "Data da baixa", "2026-11-02");
  await userEvent.click(within(dialog).getByRole("button", { name: "Registrar a baixa" }));
  expect(await within(dialog).findByText("Baixado: venda")).toBeVisible();
  // Dois meses de 100 já depreciados.
  expect(plain(within(dialog).getByRole("region", { name: "Histórico do bem" }).textContent)).toContain(
    "R$ 11.800,00 foram para o resultado",
  );
  expect(within(dialog).queryByRole("button", { name: "Corrigir o cadastro" })).not.toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("button", { name: "Desfazer a baixa" }));
  fill(dialog, "Motivo", "Venda desistida");
  await userEvent.click(within(dialog).getByRole("button", { name: "Desfazer a baixa" }));
  expect(await within(dialog).findByText("Baixa desfeita.")).toBeVisible();
  // Os dois motivos continuam no histórico.
  const history = within(dialog).getByRole("region", { name: "Histórico do bem" });
  expect(history).toHaveTextContent("02/11/2026: baixa por venda, desfeita depois. Motivo da baixa: Vendida");
  expect(history).toHaveTextContent("Motivo de desfazer: Venda desistida");

  await userEvent.click(within(dialog).getByRole("button", { name: "Fechar" }));
  pick("CNPJ", /^Filial/);
  const row = (await screen.findByText("0001 · Câmara fria vertical")).closest("tr")!;
  expect(row).toHaveTextContent(destination.name);
});

it("corrige o cadastro e cancela o errado; quem só lê vê a ficha sem as ações", async () => {
  const screens = mount();
  let dialog = await open("0003 · Gerador a diesel");
  await userEvent.click(await within(dialog).findByRole("button", { name: "Corrigir o cadastro" }));
  await userEvent.click(within(dialog).getByRole("button", { name: "Salvar a correção" }));
  expect(await within(dialog).findByText("Nenhuma alteração para salvar")).toBeVisible();
  fill(dialog, "Início do uso", "2026-11-01");
  await userEvent.click(within(dialog).getByRole("button", { name: "Salvar a correção" }));
  expect(await within(dialog).findByText("Cadastro corrigido.")).toBeVisible();
  await waitFor(() => expect(totals()[1]).toBe("R$ 350,00"));
  await userEvent.click(within(dialog).getByRole("button", { name: "Cancelar o cadastro" }));
  fill(dialog, "Motivo", "Cadastrado em dobro");
  await userEvent.click(within(dialog).getByRole("button", { name: "Cancelar o cadastro" }));
  expect(await within(dialog).findByText("Cadastro cancelado", { selector: "[data-slot=badge]" })).toBeVisible();
  await waitFor(() => expect(totals()[0]).toBe("R$ 15.000,00"));
  screens.unmount();

  mount(<FixedAssetsPage />, {
    ...session(),
    networkPermissions: session().networkPermissions.filter((p) => p !== "accounting.manage" && p !== "fiscal.export"),
  });
  dialog = await open("0001 · Câmara fria vertical");
  expect(await within(dialog).findByText("Em uso")).toBeVisible();
  expect(within(dialog).queryByRole("button", { name: "Dar baixa" })).not.toBeInTheDocument();
  expect(screen.queryByText("Cadastrar bem que já era da empresa")).not.toBeInTheDocument();
  expect(screen.queryByText("Mapa do mês para o contador")).not.toBeInTheDocument();
});

it("o bem baixado no mês aparece com a quota, fora do custo; a compra que encolheu é avisada na ficha", async () => {
  const { assets, purchases } = getAccountingStore(session()).fixed;
  Object.assign(assets[0]!, {
    disposal: {
      kind: "sold",
      disposedOn: "2026-11-02",
      disposed: { name: "Pessoa Fictícia", at: "2026-11-02T12:00:00.000Z", reason: "Vendida" },
    },
  });
  Object.assign(assets[1]!, { source: "purchase", titleId: purchases[0]!.titleId });
  Object.assign(purchases[0]!, { total: "2500.00" });
  mount();
  const row = (await screen.findByText("0001 · Câmara fria vertical")).closest("tr")!;
  expect(row).toHaveTextContent("Baixado em 02/11/2026");
  expect(totals()).toEqual(["R$ 27.000,00", "R$ 150,00", "R$ 100,00", "R$ 26.900,00"]);
  expect(screen.getByText(/soma só na depreciação do mês/)).toBeVisible();
  pick("Situação", "Baixados");
  await waitFor(() => expect(totals()[0]).toBe("R$ 12.000,00"));
  expect(screen.queryByText(/soma só na depreciação do mês/)).not.toBeInTheDocument();
  pick("Situação", "Da empresa");

  const dialog = await open("0002 · Notebook da recepção");
  expect(plain((await within(dialog).findByText(/Os bens desta compra somam/)).textContent)).toContain(
    "somam R$ 3.000,00, e a conta a pagar lançou R$ 2.500,00 no Imobilizado",
  );
  // Aumentar é recusado, e diminuir até o valor da compra resolve.
  await userEvent.click(within(dialog).getByRole("button", { name: "Corrigir o cadastro" }));
  fill(dialog, "Custo", "3.000,01");
  await userEvent.click(within(dialog).getByRole("button", { name: "Salvar a correção" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    C.problemCodeInfo("accounting.asset_purchase_exceeded").message,
  );
  fill(dialog, "Custo", "2.500,00");
  await userEvent.click(within(dialog).getByRole("button", { name: "Salvar a correção" }));
  expect(await within(dialog).findByText("Cadastro corrigido.")).toBeVisible();
  expect(within(dialog).queryByText(/Os bens desta compra somam/)).not.toBeInTheDocument();
});

it("outra pessoa mudou o bem: recarregar mostra a versão nova, e a falha ao recarregar aparece", async () => {
  const api = createAccountingMock(session());
  vi.mocked(facade.createAccountingData).mockReturnValue(api);
  mount();
  const dialog = await open("0002 · Notebook da recepção");
  await userEvent.click(await within(dialog).findByRole("button", { name: "Corrigir o cadastro" }));
  Object.assign(getAccountingStore(session()).fixed.assets[1]!, { name: "Notebook novo", version: 2 });
  fill(dialog, "Marca", "Outra marca");
  await userEvent.click(within(dialog).getByRole("button", { name: "Salvar a correção" }));
  const reload = await within(dialog).findByRole("button", { name: "Recarregar" });
  vi.spyOn(api, "fixedAsset").mockRejectedValueOnce(new Error("sem rede"));
  await userEvent.click(reload);
  expect(await within(dialog).findByRole("alert")).toBeVisible();
  expect(within(dialog).queryByText("Corrigir o cadastro")).not.toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("button", { name: "Recarregar" }));
  expect(await screen.findByRole("heading", { name: "0002 · Notebook novo" })).toBeVisible();
});

it("baixa o mapa do mês do CNPJ escolhido", async () => {
  mount();
  await userEvent.click(await screen.findByRole("button", { name: "Baixar em Excel" }));
  expect(await screen.findByText("Mapa baixado.")).toBeVisible();
  expect(vi.mocked(saveFiscalFile).mock.calls[0]![0].fileName).toBe("imobilizado_11222333_2026-11.xlsx");
});

it.each([
  ["assets_to_register", "Compras de imobilizado sem cadastro do bem"],
  ["assets_over_purchase", "Bens cadastrados acima do valor da compra"],
] as const)("o aviso do fechamento leva ao cadastro do bem: %s", async (key, label) => {
  getAccountingStore(session()).extraIssues = [
    {
      key,
      severity: "warning",
      label,
      count: 1,
      amount: "18000.00",
      items: [{ target: "title", id: null, label: "Refrigerador e nobreak", on: "2026-10-02", amount: "18000.00" }],
    },
  ];
  mount(<ClosingPage />);
  expect(await screen.findByRole("link", { name: "Refrigerador e nobreak", hidden: true })).toHaveAttribute(
    "href",
    "/contabil/imobilizado",
  );
});

it("a compra de imobilizado só aparece no Contas a pagar", () => {
  const category = (key: C.FinanceSystemCategoryKey | null, n: number): C.FinanceCategory => ({
    id: `90000000-0000-4000-8000-00000000000${n}`,
    direction: "expense",
    name: key ?? "Aluguel",
    parentId: null,
    parentName: null,
    systemKey: key,
    status: "active",
    version: 1,
  });
  const all = [category("fixed_asset_purchases", 1), category(null, 2), category("consumption_taxes", 3)];
  expect(manualExpenseCategories(all).map((c) => c.systemKey)).toEqual(["fixed_asset_purchases", null]);
  expect(otherExpenseCategories(all).map((c) => c.systemKey)).toEqual([null]);
});
