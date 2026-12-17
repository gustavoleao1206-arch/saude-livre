import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { commerceMockControls, resetCommerceStore } from "@/mocks/commerce/store";
import { createStockMock } from "@/mocks/supplies/stock";
import * as stockData from "@/features/stock/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { StockPage } from "@/features/stock/shared";
import { ProfitabilityPage } from "@/features/stock/profitability/dashboard";
import { MarginSettingsPage } from "@/features/stock/profitability/settings";
import { AbcPage } from "@/features/stock/profitability/abc";
import { PriceSimulator } from "@/features/stock/profitability/simulator";
import { formatMoney } from "@/features/purchases/money";
import { percent } from "@/features/stock/profitability/common";
import { installBrowserMocks } from "../browser-mocks";
import { admin, manager, unitId } from "./fixtures";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  resetCommerceStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
  commerceMockControls.now = suppliesMockControls.now;
  commerceMockControls.latencyMs = 0;
  window.history.replaceState(null, "", "/estoque/rentabilidade");
});
function mount(node: ReactNode, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
function apiFor(session = admin()) {
  const api = createStockMock(session);
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  return api;
}
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
}
const entityId = () => admin().units.find((u) => u.id === unitId)!.legalEntityId;
const settingsInput = {
  taxPct: "10",
  commissionPct: "5",
  otherVariablePct: "5",
  targetMarginPct: "30",
  minimumMarginPct: "10",
};

describe("navegação e acesso", () => {
  it.each([
    ["admin", true, true],
    ["gerente", true, true],
    ["aplicador", false, false],
  ] as const)("links de resultados para %s", (profile, costs, margins) => {
    mount(<StockPage title="Estoque">Conteúdo</StockPage>, getMockSession(profile));
    const nav = within(screen.getByRole("navigation", { name: "Estoque" }));
    expect(!!nav.queryByRole("link", { name: "Rentabilidade" })).toBe(costs);
    expect(!!nav.queryByRole("link", { name: "Margens e tributos" })).toBe(margins);
    expect(nav.getByRole("link", { name: "Curva ABC" })).toHaveAttribute("href", "/estoque/curva-abc");
    if (costs) expect(nav.getByRole("link", { name: "Rentabilidade" })).toHaveAttribute("aria-current", "page");
  });
  it("gestor de preços de rede sem custos acessa margens", async () => {
    const session = { ...admin(), permissions: admin().permissions.filter((p) => p !== "stock.costs.read") };
    mount(<MarginSettingsPage />, session);
    expect(await screen.findAllByRole("button", { name: /Cadastrar ·/ })).not.toHaveLength(0);
    expect(
      within(screen.getByRole("navigation", { name: "Estoque" })).getByRole("link", { name: "Margens e tributos" }),
    ).toBeVisible();
    expect(screen.queryByRole("link", { name: "Rentabilidade" })).not.toBeInTheDocument();
  });
  it.each([
    ["rentabilidade", <ProfitabilityPage key="profit" />],
    ["margens", <MarginSettingsPage key="settings" />],
  ])("%s sem custos não consulta a fachada", (_label, page) => {
    const factory = vi.spyOn(stockData, "createStockData");
    mount(page, getMockSession("aplicador"));
    expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
    expect(factory).not.toHaveBeenCalled();
  });
});

describe("rentabilidade", () => {
  it("mostra o resumo da API, estimativas, notas, alertas, custo com quatro casas e realizado expandido", async () => {
    const api = apiFor();
    const expected = await api.profitability({ unitId });
    mount(<ProfitabilityPage />);
    const summary = (await screen.findByRole("heading", { name: "Resumo do período" })).closest("section")!;
    expect(within(summary).getAllByText("Estimativa")).toHaveLength(3);
    expect(within(summary).getAllByText("Pelas alíquotas cadastradas do CNPJ.")).toHaveLength(3);
    expect(within(summary).getAllByText(formatMoney(expected.summary.revenue)).length).toBeGreaterThan(0);
    const notes = screen.getByRole("heading", { name: "Sobre estas contas" }).closest("section")!;
    expected.notes.forEach((n) => expect(within(notes).getByText(n)).toBeVisible());
    const table = screen.getByRole("table", { name: /Rentabilidade por vacina/ });
    const row = expected.rows.find((r) => r.averageCost !== null)!;
    expect(within(table).getAllByText(formatMoney(row.averageCost!, 4)).length).toBeGreaterThan(0);
    expect(within(table).getAllByText(C.STOCK_MARGIN_ALERT_LABELS.no_settings).length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole("button", { name: `Ver realizado · ${row.vaccineName}` }));
    expect(screen.getByRole("heading", { name: `Realizado · ${row.vaccineName}` })).toBeVisible();
    expect(screen.getByRole("link", { name: "Alterar na tabela de preços" })).toHaveAttribute("href", "/vendas/precos");
    const region = screen.getByRole("region", { name: "Rentabilidade por vacina" });
    expect(region).toHaveAttribute("tabindex", "0");
    await userEvent.click(screen.getByRole("button", { name: "Custo médio por dose" }));
    expect(screen.getByRole("columnheader", { name: /Custo médio por dose/ })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
  });
  it("consolidado usa a faixa de preços e consulta o período escolhido", async () => {
    const api = apiFor(),
      read = vi.spyOn(api, "profitability");
    const expected = await api.profitability({});
    mount(<ProfitabilityPage />);
    await screen.findByRole("heading", { name: "Resumo do período" });
    change("Unidade", "");
    await screen.findByText(/Consolidado ·/);
    const range = expected.rows.find((r) => r.price !== null && r.priceMax !== r.price)!;
    const row = screen.getByRole("cell", { name: range.vaccineName }).closest("tr")!;
    expect(row).toHaveTextContent(`${formatMoney(range.price!)} a ${formatMoney(range.priceMax!)}`);
    change("Período", "180");
    await waitFor(() => expect(read).toHaveBeenCalledWith({ unitId: undefined, periodDays: "180" }));
    await screen.findByRole("heading", { name: "Resumo do período" });
  });
  it("exibe todos os recortes e o vazio, e não oferece edição de preço ao gerente", async () => {
    apiFor(manager());
    mount(<ProfitabilityPage />, manager());
    await screen.findByRole("heading", { name: "Resumo do período" });
    for (const name of ["Por unidade", "Por forma de pagamento", "Avulsa × pacote", "Por mês", "Por fabricante"])
      expect(screen.getByRole("heading", { name })).toBeVisible();
    expect(screen.getAllByText("Sem dados neste recorte").length).toBeGreaterThan(0);
    expect(screen.getByRole("table", { name: "Por mês" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Alterar na tabela de preços" })).not.toBeInTheDocument();
  });
  it("o diálogo prende o foco e Esc devolve ao botão da vacina", async () => {
    apiFor();
    mount(<ProfitabilityPage />);
    const trigger = (await screen.findAllByRole("button", { name: /Simular preço ·/ }))[0]!;
    await userEvent.click(trigger);
    const dialog = screen.getByRole("dialog");
    await userEvent.tab({ shift: true });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await userEvent.tab();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("erro permite tentar de novo e o carregamento usa esqueleto", async () => {
    const api = apiFor();
    vi.spyOn(api, "profitability").mockRejectedValueOnce(new Error("falha sintética"));
    mount(<ProfitabilityPage />);
    expect(screen.getByRole("status", { name: "Carregando resultados" })).toBeVisible();
    await userEvent.click(await screen.findByRole("button", { name: "Tentar novamente" }));
    await screen.findByRole("heading", { name: "Resumo do período" });
  });
  it("selos identificam margem negativa e alertas da API; recortes de pacote e sem pagamento", async () => {
    const api = apiFor(),
      data = await api.profitability({ unitId });
    data.rows[0]!.contributionMarginPct = -12.3;
    data.rows[0]!.status = "below_minimum";
    data.rows[0]!.alerts = ["below_minimum", "last_cost_drops_margin"];
    const breakdown = {
      key: "test",
      label: "Pacote",
      revenue: "123.45",
      cardFees: "2.00",
      contribution: null,
      contributionMarginPct: null,
      grossMarginPct: 10,
    };
    data.byChannel = [breakdown];
    data.byPaymentMethod = [{ ...breakdown, method: "unpaid" }];
    vi.spyOn(api, "profitability").mockResolvedValue(data);
    mount(<ProfitabilityPage />);
    await screen.findByRole("heading", { name: "Resumo do período" });
    expect(screen.getByText("Alerta: negativo")).toBeVisible();
    expect(screen.getByText(/-12,3 %/)).toBeVisible();
    expect(screen.getByText(C.STOCK_MARGIN_ALERT_LABELS.last_cost_drops_margin)).toBeVisible();
    expect(within(screen.getByRole("table", { name: "Avulsa × pacote" })).getByText("Pacote")).toBeVisible();
    expect(screen.getByText("Sem pagamento registrado")).toBeVisible();
  });
});

describe("margens e tributos", () => {
  it("cadastra sem versão, depois altera enviando a versão lida", async () => {
    const api = apiFor(),
      write = vi.spyOn(api, "updateMarginSettings");
    mount(<MarginSettingsPage />);
    await userEvent.click((await screen.findAllByRole("button", { name: /Cadastrar ·/ }))[0]!);
    change("Tributos sobre a venda (%)", "10");
    change("Meta de margem de contribuição (%)", "30");
    change("Margem mínima (%)", "10");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await screen.findByText("Parâmetros salvos. Nenhum preço foi alterado.");
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]![1]).not.toHaveProperty("version");
    await userEvent.click(await screen.findByRole("button", { name: /Alterar ·/ }));
    change("Tributos sobre a venda (%)", "12,5");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]![1]).toMatchObject({ version: 1, taxPct: "12.5" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
  it("rejeita mínima acima da meta e soma de 100 antes de gravar", async () => {
    const api = apiFor(),
      write = vi.spyOn(api, "updateMarginSettings");
    mount(<MarginSettingsPage />);
    await userEvent.click((await screen.findAllByRole("button", { name: /Cadastrar ·/ }))[0]!);
    change("Tributos sobre a venda (%)", "10");
    change("Meta de margem de contribuição (%)", "20");
    change("Margem mínima (%)", "30");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("A margem mínima não pode passar da meta")).toBeVisible();
    change("Margem mínima (%)", "10");
    change("Tributos sobre a venda (%)", "60");
    change("Comissões (%)", "40");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("Tributos, comissões e outros custos somam 100 % ou mais")).toBeVisible();
    expect(write).not.toHaveBeenCalled();
  });
  it("409 recarrega e avisa sem repetir a escrita", async () => {
    const api = apiFor();
    await api.updateMarginSettings(entityId(), settingsInput);
    const read = vi.spyOn(api, "marginSettings"),
      write = vi
        .spyOn(api, "updateMarginSettings")
        .mockRejectedValueOnce(new ProblemError(problemFromCode("resource.version_conflict")));
    mount(<MarginSettingsPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Alterar ·/ }));
    change("Tributos sobre a venda (%)", "11");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText(/Outra pessoa alterou estes parâmetros/)).toBeVisible();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(write).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("sem canManage é só leitura; mostra referência fiscal e autoria", async () => {
    const api = apiFor(manager());
    const adminApi = createStockMock(admin());
    await adminApi.updateMarginSettings(entityId(), settingsInput);
    const data = await api.marginSettings();
    data.items[0]!.fiscal = { taxRegime: "simples_nacional", issRate: "2.00", cbsRate: "0.90", ibsRate: "0.10" };
    vi.spyOn(api, "marginSettings").mockResolvedValue(data);
    mount(<MarginSettingsPage />, manager());
    await screen.findByText(/Última alteração:/);
    expect(screen.getByText(/referência; não entra sozinha na conta/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /Cadastrar|Alterar/ })).not.toBeInTheDocument();
    expect(screen.getByText(/11.222.333\/0001-81/)).toBeVisible();
  });
});

async function simulationData() {
  const api = apiFor();
  await api.updateMarginSettings(entityId(), settingsInput);
  const data = await api.profitability({ unitId });
  const row = { ...data.rows[0]!, averageCost: "100.0000", lastCost: "120.0000", price: "250.00" };
  data.cardFeeRules = [
    {
      acquirerId: admin().user.id,
      acquirerName: "Adquirente sintética",
      mode: "debit",
      installmentsFrom: 1,
      installmentsTo: 1,
      feePct: "2.00",
    },
    {
      acquirerId: admin().user.id,
      acquirerName: "Adquirente sintética",
      mode: "credit",
      installmentsFrom: 1,
      installmentsTo: 1,
      feePct: "3.00",
    },
  ];
  return { api, data, row };
}
describe("simulador", () => {
  it("usa C.simulatePrice, indica origens, desconto e taxa ausente sem nenhuma escrita", async () => {
    const { api, data, row } = await simulationData();
    const spies = Object.keys(api).map((k) => vi.spyOn(api, k as keyof typeof api));
    const onClose = vi.fn();
    mount(<PriceSimulator data={data} row={row} legalEntityId={entityId()} onClose={onClose} />);
    expect(screen.getByText("Simulação: não altera o preço")).toBeVisible();
    expect(screen.getAllByText("Do cadastro do CNPJ")).toHaveLength(5);
    expect(screen.getByText(/Crédito parcelado: Sem regra/)).toBeVisible();
    change("Desconto a simular (%)", "10");
    const expected = C.simulatePrice({
      costPerDose: "100.0000",
      taxPct: "10",
      commissionPct: "5",
      otherPct: "5",
      targetMarginPct: "30",
      minimumMarginPct: "10",
      cardFeePct: { debit: "2.00", credit: "3.00", installment: null },
      currentPrice: "250.00",
      discountPct: "10",
    });
    const result = within(screen.getByRole("region", { name: "Resultado da simulação" }));
    for (const value of [
      expected.minimumPrice,
      expected.recommended.cash,
      expected.recommended.debit,
      expected.recommended.credit,
      expected.discountedPrice,
    ])
      expect(result.getByText(formatMoney(value!))).toBeVisible();
    for (const value of [
      expected.currentMargin.cash,
      expected.currentMargin.debit,
      expected.maxDiscountPct,
      expected.discountedMargin,
    ])
      expect(result.getByText(percent(value!))).toBeVisible();
    change("Tributos sobre a venda (%)", "11");
    expect(screen.getAllByText("Do cadastro do CNPJ")).toHaveLength(4);
    expect(screen.getByText("Digitado · estimativa")).toBeVisible();
    spies.forEach((spy) => expect(spy).not.toHaveBeenCalled());
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });
  it("mostra impossível e valida custo, percentuais e desconto sem executar conta inválida", async () => {
    const { data, row } = await simulationData();
    mount(<PriceSimulator data={data} row={row} legalEntityId={entityId()} onClose={() => {}} />);
    change("Tributos sobre a venda (%)", "60");
    change("Comissões (%)", "30");
    change("Outros custos variáveis (%)", "10");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Tributos, taxas, comissões e margem somam 100 % ou mais: não há preço que cubra",
    );
    change("Desconto a simular (%)", "101");
    expect(screen.getByText("Informe um desconto de 0 a 100 %.")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Resultado da simulação" })).not.toBeInTheDocument();
    change("Origem do custo por dose", "typed");
    change("Custo por dose (R$)", "-1");
    expect(screen.getByLabelText("Custo por dose (R$)")).toHaveAttribute("aria-invalid", "true");
  });
  it("seleciona último custo, adquirente, o modo do parcelado e as parcelas entre as faixas", async () => {
    const { data, row } = await simulationData();
    // O crédito à vista é sempre 1 parcela; o parcelado pela clínica tem as faixas e o pelo emissor, uma taxa só.
    data.cardFeeRules.push(
      {
        acquirerId: admin().user.id,
        acquirerName: "Adquirente sintética",
        mode: "installment_merchant",
        installmentsFrom: 2,
        installmentsTo: 4,
        feePct: "5.00",
      },
      {
        acquirerId: admin().user.id,
        acquirerName: "Adquirente sintética",
        mode: "installment_issuer",
        installmentsFrom: 1,
        installmentsTo: 1,
        feePct: "3.50",
      },
      {
        acquirerId: unitId,
        acquirerName: "Outra adquirente",
        mode: "installment_merchant",
        installmentsFrom: 6,
        installmentsTo: 8,
        feePct: "7.00",
      },
    );
    mount(<PriceSimulator data={data} row={row} legalEntityId={entityId()} onClose={() => {}} />);
    change("Origem do custo por dose", "last");
    expect(screen.getByLabelText("Custo por dose (R$)")).toHaveValue("120,0000");
    expect(screen.getByLabelText("Crédito parcelado")).toHaveValue("installment_merchant");
    change("Parcelas do crédito", "4");
    expect(screen.getByText(/Crédito parcelado: 5,0 %/)).toBeVisible();
    change("Crédito parcelado", "installment_issuer");
    expect(screen.queryByLabelText("Parcelas do crédito")).not.toBeInTheDocument();
    expect(screen.getByText(/Crédito parcelado: 3,5 %/)).toBeVisible();
    change("Adquirente", unitId);
    expect(screen.getByLabelText("Crédito parcelado")).toHaveValue("installment_merchant");
    expect(screen.getByLabelText("Parcelas do crédito")).toHaveValue("6");
    expect(screen.getByText(/Crédito parcelado: 7,0 %/)).toBeVisible();
    expect(
      within(screen.getByLabelText("Parcelas do crédito")).queryByRole("option", { name: "4 parcelas" }),
    ).not.toBeInTheDocument();
  });
  it("no consolidado exige CNPJ ou valores digitados, sem assumir zeros; gerente não recebe link", async () => {
    const { data, row } = await simulationData();
    mount(<PriceSimulator data={{ ...data, consolidated: true }} row={row} onClose={() => {}} />, manager());
    expect(screen.getByLabelText("Tributos sobre a venda (%)")).toHaveValue("");
    expect(screen.queryByRole("region", { name: "Resultado da simulação" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Alterar na tabela de preços" })).not.toBeInTheDocument();
    change("CNPJ dos parâmetros", entityId());
    expect(screen.getByRole("region", { name: "Resultado da simulação" })).toBeVisible();
  });
});

describe("curva ABC", () => {
  it("exibe critérios financeiros, classes e valores vindos da API", async () => {
    const api = apiFor();
    const expected = await api.abc({ unitId, criterion: "capital" });
    mount(<AbcPage />);
    await screen.findByRole("heading", { name: "Classes ABC" });
    change("Critério", "capital");
    const table = await screen.findByRole("table", { name: "Curva ABC por vacina" });
    expect(screen.getByText(/A: até 80 % do acumulado; B: até 95 %; C: o resto/)).toBeVisible();
    expected.rows.forEach((r) => {
      expect(within(table).getByText(formatMoney(r.value))).toBeVisible();
      expect(within(table).getByRole("link", { name: r.vaccineName })).toHaveAttribute(
        "href",
        `/estoque/atual?unidade=${unitId}&periodo=90&vacina=${r.vaccineId}`,
      );
    });
    for (const c of expected.classes) expect(screen.getAllByText(`Classe ${c.abcClass}`).length).toBeGreaterThan(0);
    expect(screen.getByRole("option", { name: "Margem de contribuição" })).toBeInTheDocument();
  });
  it("aplicador só vê critérios em doses", async () => {
    mount(<AbcPage />, getMockSession("aplicador"));
    await screen.findByRole("heading", { name: "Classes ABC" });
    const options = within(screen.getByLabelText("Critério")).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["Doses vendidas", "Doses aplicadas"]);
    change("Critério", "applied");
    await screen.findByText("Sem movimento neste período");
  });
  it("403 consolidado orienta a trocar critério ou unidade e permite recuperar", async () => {
    const api = apiFor(),
      original = api.abc;
    vi.spyOn(api, "abc").mockImplementation((q) =>
      !q.unitId && q.criterion === "capital"
        ? Promise.reject(new ProblemError(problemFromCode("access.forbidden")))
        : original(q),
    );
    mount(<AbcPage />);
    await screen.findByRole("heading", { name: "Classes ABC" });
    change("Critério", "capital");
    await screen.findByRole("table", { name: "Curva ABC por vacina" });
    change("Unidade", "");
    expect(
      await screen.findByText(
        "Seu perfil não vê valores em todas as unidades: escolha um critério em doses ou uma unidade",
      ),
    ).toBeVisible();
    change("Critério", "applied");
    await screen.findByText("Sem movimento neste período");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("sem dados mostra Sem movimento neste período", async () => {
    const api = apiFor(),
      data = await api.abc({ unitId });
    vi.spyOn(api, "abc").mockResolvedValue({
      ...data,
      total: "0",
      rows: [],
      classes: C.ABC_CLASSES.map((abcClass) => ({ abcClass, count: 0, share: 0 })),
    });
    mount(<AbcPage />);
    expect(await screen.findByText("Sem movimento neste período")).toBeVisible();
    expect(screen.queryByRole("table", { name: "Curva ABC por vacina" })).not.toBeInTheDocument();
  });
});

it("links dos gráficos selecionam a vacina e o período e permitem remover a seleção", async () => {
  const api = apiFor();
  const expected = await api.profitability({ unitId, periodDays: "180" });
  const vaccine = expected.rows[0]!;
  window.history.replaceState(
    null,
    "",
    `/estoque/rentabilidade?unitId=${unitId}&periodDays=180&vaccineId=${vaccine.vaccineId}`,
  );
  mount(<ProfitabilityPage />);
  const table = await screen.findByRole("region", { name: "Rentabilidade por vacina" });
  expect(screen.getByLabelText("Período")).toHaveValue("180");
  expect(within(table).getByText(vaccine.vaccineName)).toBeVisible();
  if (expected.rows[1]) expect(within(table).queryByText(expected.rows[1].vaccineName)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Ver todas as vacinas" }));
  expect(window.location.search).not.toContain("vaccineId");
  if (expected.rows[1]) expect(within(table).getByText(expected.rows[1].vaccineName)).toBeVisible();
});

it("seleciona e limpa o detalhamento mensal também pelo teclado", async () => {
  const api = apiFor();
  const data = await api.profitability({ unitId });
  const month = {
    key: "2026-11",
    label: "novembro",
    revenue: "500.00",
    cardFees: "0.00",
    contribution: "100.00",
    contributionMarginPct: 20,
    grossMarginPct: 25,
  };
  vi.spyOn(api, "profitability").mockResolvedValue({
    ...data,
    byMonth: [month, { ...month, key: "2026-10", revenue: "300.00" }],
  });
  mount(<ProfitabilityPage />);
  const table = await screen.findByRole("table", { name: "Por mês" });
  const button = within(table).getByRole("button", { name: /novembro/ });
  button.focus();
  await userEvent.keyboard("{Enter}");
  expect(window.location.search).toContain("month=2026-11");
  expect(within(table).queryByRole("button", { name: /outubro/ })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Ver todos os meses" }));
  expect(within(table).getByRole("button", { name: /outubro/ })).toBeVisible();
});
