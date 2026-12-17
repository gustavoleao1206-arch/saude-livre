import { beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { getSuppliesStore, resetSuppliesStore, supplyId } from "@/mocks/supplies/store";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { PurchaseSuggestionsPage } from "@/features/purchases/suggestions/page";
import { PurchasesPage } from "@/features/purchases/list";
import Page from "@/app/(app)/compras/sugestao/page";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  suppliers: vi.fn(),
  orders: vi.fn(),
  push: vi.fn(),
  session: vi.fn(),
  params: vi.fn(() => new URLSearchParams()),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: mocks.params,
  useRouter: () => ({ push: mocks.push, refresh: vi.fn() }),
}));
vi.mock("@/lib/session/server", () => ({ requireSession: mocks.session }));
vi.mock("@/features/purchases/suggestions-data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/purchases/suggestions-data")>()),
  createPurchaseSuggestionsData: () => ({ list: mocks.list }),
}));
vi.mock("@/features/purchases/data", () => ({
  createPurchasesData: () => ({ create: mocks.create, list: mocks.orders }),
}));
vi.mock("@/features/suppliers/data", () => ({ createSuppliersData: () => ({ list: mocks.suppliers }) }));

const session = getMockSession("admin");
const suggestion: C.PurchaseSuggestion = {
  vaccineId: supplyId(901),
  vaccineName: "Vacina de teste",
  usedLast90Days: 135,
  coverageNeed: 45,
  scheduled: 10,
  pendingDoses: 5,
  minimum: 20,
  available: 30,
  openOrders: 10,
  incomingTransfers: 0,
  // (0.54.0) A perda por vencimento dos últimos 90 dias (só informação).
  expiryLoss: { doses: 0, percent: 0, warning: false },
  suggestedDoses: 40,
  outflow: { d30: 30, d60: 60, d90: 90, d365: 90 },
  historyDays: 120,
  history: "ok",
  dailyAverage: 1,
  lastYearSamePeriod: null,
  demand: 45,
  expiringBeforeUse: 0,
  usable: 30,
  transferable: 0,
  suggestedBeforeTransfers: 40,
  ruptureOn: null,
  ruptureRisk: false,
  buyBy: null,
  coverageAfterDays: null,
  supplier: null,
  leadTime: null,
  lastCostPerDose: null,
  estimatedCost: null,
  products: [
    {
      id: supplyId(911),
      tradeName: "Apresentação Alfa",
      manufacturer: "Fabricante fictício",
      dosesPerPack: 10,
      suggestedPacks: 4,
    },
    {
      id: supplyId(912),
      tradeName: "Apresentação Beta",
      manufacturer: "Fabricante fictício",
      dosesPerPack: 5,
      suggestedPacks: 8,
    },
    {
      id: supplyId(913),
      tradeName: "Apresentação Gama",
      manufacturer: "Fabricante fictício",
      dosesPerPack: 1,
      suggestedPacks: 40,
    },
  ],
};
const zero: C.PurchaseSuggestion = {
  ...suggestion,
  vaccineId: supplyId(902),
  vaccineName: "Vacina sem compra",
  suggestedDoses: 0,
  available: 100,
  products: [],
};
const failure = (code: C.ProblemCode = "internal_error") => new ProblemError(problemFromCode(code));
const seller = () => getSuppliesStore(session).suppliers[0]!;
function mount(node: ReactNode = <PurchaseSuggestionsPage />, context = session) {
  return render(<SessionProvider session={context}>{node}</SessionProvider>);
}
function product(name = "Apresentação Alfa") {
  return within(screen.getByRole("group", { name }));
}
async function fill() {
  await screen.findByRole("group", { name: "Apresentação Alfa" });
  fireEvent.change(product().getByLabelText("Preço da embalagem (R$)"), { target: { value: "350,1234" } });
  await screen.findByRole("option", { name: seller().tradeName ?? seller().corporateName });
  fireEvent.change(screen.getByLabelText("Fornecedor", { exact: true }), { target: { value: seller().id } });
}
const submit = () => fireEvent.click(screen.getByRole("button", { name: "Criar rascunho do pedido" }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.params.mockImplementation(() => new URLSearchParams());
  resetSuppliesStore();
  mocks.list.mockReset().mockImplementation(async ({ coverageDays }) => ({
    coverageDays,
    today: "2026-12-09",
    financial: false,
    items: [zero, suggestion],
  }));
  mocks.create.mockReset().mockResolvedValue({ id: supplyId(999) });
  mocks.suppliers.mockReset().mockImplementation(async () => ({ items: [seller()], nextCursor: null }));
  mocks.orders.mockReset().mockResolvedValue({ items: [], nextCursor: null });
  mocks.session.mockResolvedValue(session);
});

it.each([true, false])("botão na lista respeita purchases.write: %s", async (allowed) => {
  const context = { ...session, permissions: session.permissions.filter((p) => allowed || p !== "purchases.write") };
  mount(<PurchasesPage />, context);
  await waitFor(() => expect(mocks.orders).toHaveBeenCalled());
  if (allowed)
    expect(screen.getByRole("link", { name: "Sugestão de compra" })).toHaveAttribute("href", "/compras/sugestao");
  else expect(screen.queryByRole("link", { name: "Sugestão de compra" })).not.toBeInTheDocument();
});

it.each([true, false])("rota protegida exige sessão e purchases.write: %s", async (allowed) => {
  const context = { ...session, permissions: session.permissions.filter((p) => allowed || p !== "purchases.write") };
  mocks.session.mockResolvedValue(context);
  mount(await Page(), context);
  expect(mocks.session).toHaveBeenCalledOnce();
  if (allowed) await screen.findByRole("table");
  else {
    expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
    expect(mocks.list).not.toHaveBeenCalled();
  }
});

it("nega também no cliente e não consulta fachadas", () => {
  mount(<PurchaseSuggestionsPage />, { ...session, permissions: [] });
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(mocks.list).not.toHaveBeenCalled();
  expect(mocks.suppliers).not.toHaveBeenCalled();
});

it("usa a unidade ativa, começa em 30 e altera cobertura pelos campos e atalhos", async () => {
  mount();
  await screen.findByRole("table");
  expect(mocks.list).toHaveBeenCalledWith({ unitId: session.activeUnitId, coverageDays: 30 });
  expect(screen.getByText(session.units.find((u) => u.id === session.activeUnitId)!.name)).toBeVisible();
  fireEvent.change(screen.getByLabelText("Cobertura (dias)"), { target: { value: "45" } });
  await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith({ unitId: session.activeUnitId, coverageDays: 45 }));
  fireEvent.click(screen.getByRole("button", { name: "60 dias" }));
  await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith({ unitId: session.activeUnitId, coverageDays: 60 }));
});

it.each(["6", "181", ""])("mostra erro do contrato para cobertura inválida %s sem consultar", async (value) => {
  mount();
  await screen.findByRole("table");
  mocks.list.mockClear();
  const input = screen.getByLabelText("Cobertura (dias)");
  input.focus();
  fireEvent.change(input, { target: { value } });
  expect(screen.getByText("A cobertura vai de 7 a 180 dias")).toBeVisible();
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(input).toHaveAccessibleDescription(/A cobertura vai de 7 a 180 dias/);
  expect(input).toHaveFocus();
  expect(mocks.list).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Criar rascunho do pedido" })).toBeDisabled();
});

it("exibe caption, números, zeros no fim e conta expansível com foco acessível", async () => {
  mount();
  const table = await screen.findByRole("table", { name: "Sugestão de compra por vacina · cobertura de 30 dias" });
  const headers = within(table)
    .getAllByRole("columnheader")
    .map((node) => node.textContent);
  expect(headers).toEqual(["Vacina", "Disponíveis usáveis", "Demanda", "Sugestão (doses)", "Ruptura", "Pedir até"]);
  expect(
    within(table)
      .getAllByRole("rowheader")
      .map((node) => node.textContent),
  ).toEqual(["Vacina de teste", "Vacina sem compraSem compra nesta cobertura"]);
  const row = screen.getByRole("rowheader", { name: "Vacina de teste" }).closest("tr")!;
  expect(
    within(row)
      .getAllByRole("cell")
      .map((node) => node.lastChild?.textContent),
  ).toEqual(["30", "45", "40", "Não informada", "Não informada"]);
  const summary = within(row.closest("tbody")!).getByText("Como calculamos", { selector: "summary", exact: false });
  summary.focus();
  expect(summary).toHaveFocus();
  // O JSDOM não simula a ativação nativa de summary por Enter.
  await userEvent.setup().click(summary);
  expect(summary.closest("details")).toHaveAttribute("open");
  expect(
    within(row.closest("tbody")!).getByText(
      "Demanda (45) + mínimo (20) − usáveis (30) − pedidos em aberto (10) − transferências a caminho (0) = 40 doses antes das transferências possíveis, limitado a zero.",
    ),
  ).toBeVisible();
  expect(within(row.closest("tbody")!).getByText(/A demanda é a maior entre a média/)).toBeVisible();
});

it("cria só linhas com embalagem e preço, mostra alçadas e navega para o detalhe", async () => {
  mount();
  await fill();
  fireEvent.change(product("Apresentação Beta").getByLabelText("Preço da embalagem (R$)"), {
    target: { value: "100,00" },
  });
  fireEvent.change(product("Apresentação Beta").getByLabelText("Embalagens"), { target: { value: "0" } });
  fireEvent.change(screen.getByLabelText("Previsão de entrega"), { target: { value: "2026-12-15" } });
  fireEvent.change(screen.getByLabelText("Observações"), { target: { value: "Conferir apresentações" } });
  expect(screen.getByText("1 item · 40 doses no rascunho")).toBeVisible();
  expect(product().getByText("= 40 doses · 0 tira a linha")).toBeVisible();
  expect(
    screen.getByText(
      "O pedido nasce como rascunho e segue as alçadas de aprovação de sempre. Nada é aprovado nem enviado sozinho.",
    ),
  ).toBeVisible();
  submit();
  await waitFor(() =>
    expect(mocks.create).toHaveBeenCalledWith({
      unitId: session.activeUnitId,
      supplierId: seller().id,
      notes: "Conferir apresentações",
      expectedOn: "2026-12-15",
      items: [{ productId: supplyId(911), packs: 4, packPrice: "350.1234" }],
    }),
  );
  expect(mocks.push).toHaveBeenCalledWith(`/compras/${supplyId(999)}`);
});

it.each(["supplier.inactive", "catalog.product_inactive"] as const)(
  "exibe %s, foca o erro e preserva campos para nova tentativa",
  async (code) => {
    mocks.create.mockRejectedValueOnce(failure(code));
    mount();
    await fill();
    fireEvent.change(screen.getByLabelText("Observações"), { target: { value: "Manter texto" } });
    submit();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(C.problemCodeInfo(code).message);
    await waitFor(() => expect(alert).toHaveFocus());
    expect(product().getByLabelText("Preço da embalagem (R$)")).toHaveValue("350,1234");
    expect(screen.getByLabelText("Observações")).toHaveValue("Manter texto");
    expect(screen.getByLabelText("Fornecedor", { exact: true })).toHaveValue(seller().id);
    expect(mocks.push).not.toHaveBeenCalled();
    submit();
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
  },
);

it("erros do contrato ficam no campo e no resumo focado", async () => {
  mount();
  await screen.findByRole("table");
  fireEvent.change(product().getByLabelText("Preço da embalagem (R$)"), { target: { value: "10,00" } });
  submit();
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Selecione o fornecedor");
  expect(alert).toHaveFocus();
  expect(screen.getByLabelText("Fornecedor", { exact: true })).toHaveAccessibleDescription("Selecione o fornecedor");
  expect(mocks.create).not.toHaveBeenCalled();
});

it("recusa preço inválido e embalagens fracionadas sem perder a edição", async () => {
  mount();
  await fill();
  fireEvent.change(product().getByLabelText("Preço da embalagem (R$)"), { target: { value: "350.50" } });
  fireEvent.change(product().getByLabelText("Embalagens"), { target: { value: "1.5" } });
  submit();
  expect(await screen.findByRole("alert")).toHaveFocus();
  expect(product().getByLabelText("Preço da embalagem (R$)")).toHaveAttribute("aria-invalid", "true");
  expect(product().getByLabelText("Embalagens")).toHaveAttribute("aria-invalid", "true");
  expect(mocks.create).not.toHaveBeenCalled();
});

it("mapeia erro de item da API para a apresentação escolhida, após excluir linhas sem preço", async () => {
  mocks.create.mockRejectedValue(
    new ProblemError(
      problemFromCode("validation_failed", {
        errors: [{ path: "items.0.packPrice", message: "Preço recusado no teste" }],
      }),
    ),
  );
  mount();
  await screen.findByRole("table");
  fireEvent.change(product("Apresentação Beta").getByLabelText("Preço da embalagem (R$)"), {
    target: { value: "20,00" },
  });
  fireEvent.change(screen.getByLabelText("Fornecedor", { exact: true }), { target: { value: seller().id } });
  submit();
  await screen.findByRole("alert");
  expect(product("Apresentação Beta").getByLabelText("Preço da embalagem (R$)")).toHaveAccessibleDescription(
    /Preço recusado no teste/,
  );
  expect(product().getByLabelText("Preço da embalagem (R$)")).toHaveAttribute("aria-invalid", "false");
});

it("busca apenas fornecedores ativos e conserva a seleção ao buscar outro nome", async () => {
  mount();
  await fill();
  expect(mocks.suppliers).toHaveBeenCalledWith(expect.objectContaining({ status: "active" }));
  mocks.suppliers.mockResolvedValue({ items: [], nextCursor: null });
  fireEvent.change(screen.getByLabelText("Buscar fornecedor"), { target: { value: "Outro" } });
  await waitFor(() =>
    expect(mocks.suppliers).toHaveBeenLastCalledWith(expect.objectContaining({ status: "active", q: "Outro" })),
  );
  expect(await screen.findByText("Nenhum fornecedor ativo encontrado nesta busca.")).toBeVisible();
  expect(screen.getByLabelText("Fornecedor", { exact: true })).toHaveValue(seller().id);
});

it("carrega, exibe erro com nova tentativa e estado vazio", async () => {
  let reject!: (reason: unknown) => void;
  mocks.list.mockReturnValueOnce(
    new Promise((_resolve, fail) => {
      reject = fail;
    }),
  );
  mount();
  expect(screen.getByRole("status", { name: "Carregando dados" })).toBeVisible();
  await act(async () => reject(failure()));
  expect(screen.getByRole("alert")).toBeVisible();
  mocks.list.mockResolvedValueOnce({ coverageDays: 30, items: [] });
  fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
  expect(await screen.findByText("Ainda não há dados para sugerir compras nesta unidade")).toBeVisible();
});

it("mantém edições ao atualizar cobertura e ignora resposta atrasada", async () => {
  mount();
  await fill();
  let resolve!: (value: C.PurchaseSuggestionList) => void;
  mocks.list.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "60 dias" }));
  fireEvent.click(screen.getByRole("button", { name: "90 dias" }));
  await screen.findByRole("table", { name: /cobertura de 90 dias/ });
  await act(async () => resolve({ coverageDays: 60, today: "2026-12-09", financial: false, items: [] }));
  expect(screen.getByRole("table", { name: /cobertura de 90 dias/ })).toBeVisible();
  expect(product().getByLabelText("Preço da embalagem (R$)")).toHaveValue("350,1234");
});

it("o contrato recusa mais de 50 itens antes da criação", async () => {
  mocks.list.mockResolvedValue({
    coverageDays: 30,
    items: [
      {
        ...suggestion,
        products: Array.from({ length: 51 }, (_, index) => ({
          ...suggestion.products[0]!,
          id: supplyId(1000 + index),
          tradeName: `Produto ${index}`,
        })),
      },
    ],
  });
  mount();
  await screen.findByRole("table");
  for (const input of screen.getAllByLabelText("Preço da embalagem (R$)"))
    fireEvent.change(input, { target: { value: "10,00" } });
  fireEvent.change(screen.getByLabelText("Fornecedor", { exact: true }), { target: { value: seller().id } });
  submit();
  expect(await screen.findByRole("alert")).toHaveTextContent("Use no máximo 50 itens");
  expect(mocks.create).not.toHaveBeenCalled();
});

it("sem linhas com preço, mostra a mensagem do contrato e não cria pedido", async () => {
  mount();
  await screen.findByRole("table");
  fireEvent.change(screen.getByLabelText("Fornecedor", { exact: true }), { target: { value: seller().id } });
  submit();
  expect(await screen.findByRole("alert")).toHaveTextContent("Inclua ao menos um item");
  expect(mocks.create).not.toHaveBeenCalled();
});

it("trocar a unidade limpa o rascunho e consulta somente a nova unidade", async () => {
  const view = mount();
  await fill();
  fireEvent.change(screen.getByLabelText("Observações"), { target: { value: "Texto da unidade anterior" } });
  const next = { ...session, activeUnitId: session.units.find((unit) => unit.id !== session.activeUnitId)!.id };
  view.rerender(
    <SessionProvider session={next}>
      <PurchaseSuggestionsPage />
    </SessionProvider>,
  );
  await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith({ unitId: next.activeUnitId, coverageDays: 30 }));
  await screen.findByRole("table");
  expect(product().getByLabelText("Preço da embalagem (R$)")).toHaveValue("");
  expect(screen.getByLabelText("Fornecedor", { exact: true })).toHaveValue("");
  expect(screen.getByLabelText("Observações")).toHaveValue("");
});

it("bloqueia envios repetidos enquanto cria o rascunho", async () => {
  let resolve!: (value: { id: string }) => void;
  mocks.create.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  mount();
  await fill();
  submit();
  submit();
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Criar rascunho do pedido" })).toBeDisabled();
  expect(product().getByLabelText("Embalagens")).toBeDisabled();
  await act(async () => resolve({ id: supplyId(999) }));
  expect(mocks.push).toHaveBeenCalledOnce();
});
it.each([true, false])(
  "mostra histórico, risco, conta ampliada, transferência e custo conforme financial=%s",
  async (financial) => {
    mocks.list.mockResolvedValue({
      coverageDays: 30,
      today: "2026-12-09",
      financial,
      items: [
        {
          ...suggestion,
          history: "short",
          historyDays: 20,
          ruptureRisk: true,
          ruptureOn: "2026-12-15",
          buyBy: "2026-12-09",
          transferable: 5,
          expiringBeforeUse: 4,
          supplier: { id: seller().id, name: "Fornecedor histórico" },
          leadTime: { days: 7, samples: 3, basis: "supplier_vaccine" },
          lastYearSamePeriod: 28,
          lastCostPerDose: "2.1234",
          estimatedCost: "84.94",
        },
        { ...zero, history: "none" },
      ],
    });
    mount();
    await screen.findByText("Histórico de 20 dias");
    expect(screen.getByText("Sem saída em 90 dias")).toBeVisible();
    expect(screen.getByText("Risco de falta antes de chegar")).toBeVisible();
    const row = screen.getByText("Histórico de 20 dias").closest("tbody")!;
    fireEvent.click(within(row).getByText(/Como calculamos/, { selector: "summary" }));
    expect(within(row).getByText("Saída líquida em 365 dias")).toBeVisible();
    expect(within(row).getByText("Vencem antes do uso")).toBeVisible();
    expect(within(row).getByText(/≈ 7 dias \(3 pedidos\)/)).toBeVisible();
    expect(within(row).getByText(/Mesmo período do ano passado: 28/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Ver sugestão de transferência" })).toHaveAttribute(
      "href",
      `/estoque/transferencias/sugestoes?vaccineId=${suggestion.vaccineId}`,
    );
    if (financial) expect(within(row).getByText("Último custo por dose: R$ 2,1234")).toBeVisible();
    else expect(screen.queryByText(/Último custo por dose/)).not.toBeInTheDocument();
  },
);
it("Pedir cotação preenche apresentações e embalagens sem exigir preço e abre o detalhe após confirmar", async () => {
  const p = getSuppliesStore(session).products.find((p) => p.status === "active")!;
  mocks.list.mockResolvedValue({
    coverageDays: 30,
    today: "2026-12-09",
    financial: false,
    items: [{ ...suggestion, products: [{ ...p, suggestedPacks: 4 }] }],
  });
  mount();
  await screen.findByRole("table");
  fireEvent.change(screen.getByLabelText("Embalagens"), { target: { value: "6" } });
  fireEvent.click(screen.getByRole("button", { name: "Pedir cotação" }));
  const dialog = screen.getByRole("dialog");
  await within(dialog).findByLabelText("Apresentação 1");
  expect(within(dialog).getByLabelText("Apresentação 1")).toHaveValue(p.id);
  expect(within(dialog).getByLabelText("Embalagens 1")).toHaveValue(6);
  expect(mocks.push).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByLabelText(seller().tradeName ?? seller().corporateName));
  fireEvent.click(within(dialog).getByRole("button", { name: "Criar cotação" }));
  await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(expect.stringMatching(/^\/compras\/cotacoes\//)));
  expect(mocks.create).not.toHaveBeenCalled();
});

it("compara unidades e encaminha só o remanejamento da vacina, destino e prazo escolhidos", async () => {
  const unit: C.PurchasePlanningUnit = {
    unitId: session.activeUnitId,
    unitName: "Serraria",
    today: "2026-12-09",
    history: "none",
    physical: 8,
    free: 0,
    blocked: 8,
    expired: 0,
    reserved: 0,
    scheduledReserved: 0,
    usable: 0,
    demand: 0,
    minimum: 20,
    ideal: 25,
    maximum: 35,
    transferable: 0,
    coverageDays: null,
    ruptureOn: null,
  };
  const other = {
    ...unit,
    unitId: supplyId(731),
    unitName: "Ponta Verde",
    blocked: 0,
    physical: 26,
    free: 26,
    usable: 26,
    transferable: 6,
  };
  const item = {
    ...suggestion,
    history: "none" as const,
    historyDays: 0,
    demand: 0,
    usable: 0,
    suggestedBeforeTransfers: 20,
    transferable: 6,
    suggestedDoses: 14,
    planning: {
      unitId: unit.unitId,
      historyFrom: "2026-09-10",
      horizonUntil: "2027-04-08",
      projectedDoses: 20,
      aboveMaximum: false,
      belowIdeal: true,
      units: [unit, other],
    },
  };
  mocks.params.mockImplementation(() => new URLSearchParams({ vaccineId: item.vaccineId, coverageDays: "120" }));
  mocks.list.mockResolvedValue({ coverageDays: 120, today: unit.today, financial: false, items: [item, zero] });
  mount();
  expect(await screen.findByText(/8 doses físicas estão bloqueadas/)).toBeVisible();
  expect(screen.getByText(/Cobertura atual · Sem estimativa/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Preparar pedido manual" })).toHaveAttribute("href", "/compras/novo");
  expect(screen.getByText("14 para comprar.")).toBeVisible();
  expect(screen.queryByText("Vacina sem compra")).not.toBeInTheDocument();
  const link = screen.getByRole("link", { name: "Remanejar até 6 doses" });
  expect(link).toHaveAttribute(
    "href",
    `/estoque/transferencias/sugestoes?vaccineId=${item.vaccineId}&toUnitId=${unit.unitId}&horizonDays=120`,
  );
  fireEvent.click(screen.getByText(/Como calculamos/, { selector: "summary" }));
  expect(screen.getByRole("heading", { name: "Ponta Verde" })).toBeVisible();
  expect(screen.getByText("Pode enviar até 6 doses")).toBeVisible();
  expect(screen.getByText(/As aplicações de 10\/09\/2026 a 09\/12\/2026/)).toBeVisible();
  expect(screen.getByText(/abaixo do ideal de 25/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Ver todas" }));
  expect(screen.getByText("Vacina sem compra")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Filtrar por vacina"), { target: { value: "desconhecida" } });
  expect(screen.getByText(/Nenhuma vacina encontrada/)).toBeVisible();
  expect(mocks.create).not.toHaveBeenCalled();
});
