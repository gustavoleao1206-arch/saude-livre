import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { getMockSession } from "@/mocks/session";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { createStockMock } from "@/mocks/supplies/stock";
import * as facade from "@/features/stock/data";
import { StockAssistantPage, DECISION_NOTICE } from "@/features/stock/insights/assistant";
import { installBrowserMocks } from "../browser-mocks";
import { admin, unitId } from "./fixtures";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
  window.history.replaceState(null, "", "/estoque/assistente");
});
function mount(session = admin(), api = createStockMock(session)) {
  vi.spyOn(facade, "createStockData").mockReturnValue(api);
  return render(
    <SessionProvider session={session}>
      <StockAssistantPage />
    </SessionProvider>,
  );
}
it("lista fechada na ordem do contrato, sem texto livre ou promessa de IA", () => {
  const api = createStockMock(admin());
  const spy = vi.spyOn(api, "assistantAnswer");
  mount(admin(), api);
  const questions = within(screen.getByRole("group", { name: "Perguntas do estoque" })).getAllByRole("button");
  expect(questions.map((q) => q.textContent)).toEqual(
    C.STOCK_ASSISTANT_QUESTIONS.map((q) => C.STOCK_ASSISTANT_CATALOG[q].label),
  );
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.getByText(DECISION_NOTICE)).toBeVisible();
  expect(screen.queryByText(/em breve/i)).not.toBeInTheDocument();
  expect(spy).not.toHaveBeenCalled();
});
it("pergunta por teclado consulta só a fachada, mostra procedência e link sem ações", async () => {
  const api = createStockMock(admin());
  const expected = await api.assistantAnswer("near_expiry", { unitId });
  const spy = vi.spyOn(api, "assistantAnswer");
  mount(admin(), api);
  const button = screen.getByRole("button", { name: C.STOCK_ASSISTANT_CATALOG.near_expiry.label });
  button.focus();
  await userEvent.keyboard("{Enter}");
  await screen.findByText(expected.answer);
  expect(spy).toHaveBeenLastCalledWith("near_expiry", { unitId });
  expect(screen.getByText(expected.source)).toBeVisible();
  expect(screen.getByText(expected.period.label)).toBeVisible();
  expect(screen.getByText(expected.method)).toBeVisible();
  expect(screen.getByText("Unidades:").parentElement).toHaveTextContent(expected.units[0]!.name);
  expect(screen.getByText("Gerado em:").parentElement).toHaveTextContent("13/11/2026");
  expect(screen.getByRole("link", { name: "Abrir Lotes e vencimentos" })).toHaveAttribute(
    "href",
    `${expected.href}?unidade=${unitId}&faixa=d0_7%2Cd8_15%2Cd16_30`,
  );
  const response = screen.getByText(expected.answer).closest("section")!;
  expect(within(response).queryByRole("button")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^(Comprar|Transferir|Ajustar)( |$)/ })).not.toBeInTheDocument();
  expect(new URLSearchParams(window.location.search).get("pergunta")).toBe("near_expiry");
  expect(new URLSearchParams(window.location.search).get("unidade")).toBe(unitId);
});
it("sem custos esconde as perguntas correspondentes e mostra o aviso", () => {
  mount(getMockSession("aplicador"));
  for (const q of C.STOCK_ASSISTANT_QUESTIONS) {
    const button = screen.queryByRole("button", { name: C.STOCK_ASSISTANT_CATALOG[q].label });
    if (C.STOCK_ASSISTANT_CATALOG[q].costs) expect(button).not.toBeInTheDocument();
    else expect(button).toBeVisible();
  }
  expect(screen.getByText("As perguntas sobre custo aparecem só para quem vê os custos.")).toBeVisible();
});
it("URL de pergunta de custo sem permissão não exibe resposta", async () => {
  window.history.replaceState(null, "", "/estoque/assistente?pergunta=stock_investment");
  const session = getMockSession("aplicador");
  const api = createStockMock(session);
  const spy = vi.spyOn(api, "assistantAnswer");
  mount(session, api);
  expect(screen.getByText("Você não tem permissão para consultar os custos nesta seleção.")).toBeVisible();
  await waitFor(() => expect(spy).toHaveBeenCalledWith("stock_investment", { unitId }));
  expect(screen.queryByRole("link", { name: /^Abrir / })).not.toBeInTheDocument();
  expect(document.body.textContent).not.toContain("R$");
});
it("access.forbidden da API substitui a resposta por mensagem de permissão", async () => {
  window.history.replaceState(null, "", "/estoque/assistente?pergunta=near_expiry");
  const api = createStockMock(admin());
  vi.spyOn(api, "assistantAnswer").mockRejectedValue(
    new ProblemError(problemFromCode("access.forbidden", { detail: "Sem permissão nesta unidade" })),
  );
  mount(admin(), api);
  expect(await screen.findByText("Sem permissão nesta unidade")).toBeVisible();
  expect(screen.queryByRole("link", { name: /^Abrir / })).not.toBeInTheDocument();
});
it("selo de estimativa, limite de linhas e notas ficam visíveis", async () => {
  const api = createStockMock(admin());
  const data = await api.assistantAnswer("buy_this_week", { unitId });
  vi.spyOn(api, "assistantAnswer").mockResolvedValue({ ...data, truncated: true, notes: ["Nota sintética da API"] });
  mount(admin(), api);
  await userEvent.click(screen.getByRole("button", { name: C.STOCK_ASSISTANT_CATALOG.buy_this_week.label }));
  expect(await screen.findByText("Estimativa", { exact: true })).toBeVisible();
  expect(screen.getByText("Mostrando as 20 primeiras. Veja tudo na tela de origem.")).toBeVisible();
  expect(screen.getByText("Nota sintética da API")).toBeVisible();
  expect(screen.getByRole("link", { name: /^Abrir Sugestão de compra/ })).toHaveAttribute(
    "href",
    `${data.href}?unitId=${unitId}`,
  );
});
it("formata moeda com precisão recebida, percentual, data, inteiro e nulo", async () => {
  window.history.replaceState(null, "", "/estoque/assistente?pergunta=cost_increase");
  const api = createStockMock(admin());
  const data = await api.assistantAnswer("cost_increase", { unitId });
  vi.spyOn(api, "assistantAnswer").mockResolvedValue({
    ...data,
    columns: [
      { key: "money", label: "Total", type: "money", cost: true },
      { key: "dose", label: "Por dose", type: "money", cost: true },
      { key: "percent", label: "Variação", type: "percent", cost: false },
      { key: "date", label: "Data", type: "date", cost: false },
      { key: "integer", label: "Doses", type: "integer", cost: false },
      { key: "missing", label: "Ausente", type: "money", cost: true },
    ],
    rows: [{ money: "1234.50", dose: "15.0000", percent: 12.5, date: "2026-11-13", integer: 1200, missing: null }],
  });
  mount(admin(), api);
  const table = await screen.findByRole("table");
  expect(table).toHaveTextContent("R$ 1.234,50");
  expect(table).toHaveTextContent("R$ 15,0000");
  expect(table).toHaveTextContent("12,5%");
  expect(table).toHaveTextContent("13/11/2026");
  expect(table).toHaveTextContent("1.200");
  expect(table).toHaveTextContent("—");
});
it("trocar unidade atualiza URL, limpa resposta anterior e ignora resposta atrasada", async () => {
  window.history.replaceState(null, "", "/estoque/assistente?pergunta=near_expiry");
  const api = createStockMock(admin());
  const original = await api.assistantAnswer("near_expiry", { unitId });
  let resolve!: (value: C.StockAssistantAnswer) => void;
  const spy = vi
    .spyOn(api, "assistantAnswer")
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    )
    .mockResolvedValue({ ...original, answer: "Resposta consolidada sintética" });
  mount(admin(), api);
  expect(screen.getByRole("status", { name: "Carregando dados do estoque" })).toBeVisible();
  await userEvent.selectOptions(screen.getByLabelText("Unidade"), "0");
  await screen.findByText("Resposta consolidada sintética");
  expect(spy).toHaveBeenLastCalledWith("near_expiry", { unitId: undefined });
  await act(async () => resolve(original));
  expect(screen.queryByText(original.answer)).not.toBeInTheDocument();
  expect(new URLSearchParams(window.location.search).get("unidade")).toBe("0");
});
it("erro recuperável, vazio e pergunta inválida não geram texto livre", async () => {
  window.history.replaceState(null, "", "/estoque/assistente?pergunta=near_expiry");
  const api = createStockMock(admin());
  const data = await api.assistantAnswer("near_expiry", { unitId });
  const spy = vi
    .spyOn(api, "assistantAnswer")
    .mockRejectedValueOnce(new Error("indisponível"))
    .mockResolvedValue({ ...data, rows: [] });
  mount(admin(), api);
  await userEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
  expect(await screen.findByText("Nenhum registro nesta seleção.")).toBeVisible();
  act(() => {
    window.history.replaceState(null, "", "/estoque/assistente?pergunta=texto_livre");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(screen.getByText("Escolha uma pergunta da lista.")).toBeVisible();
  expect(spy).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});
it("stock.read impede consulta; pergunta segue permissão da unidade selecionada", async () => {
  const session = { ...admin(), permissions: [] };
  const api = createStockMock(session);
  const spy = vi.spyOn(api, "assistantAnswer");
  window.history.replaceState(null, "", "/estoque/assistente?pergunta=near_expiry");
  const view = mount(session, api);
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(spy).not.toHaveBeenCalled();
  view.unmount();
  const scoped = admin();
  const remote = scoped.units[1]!;
  scoped.units = scoped.units.map((u) => ({
    ...u,
    permissions: u.id === remote.id ? ["stock.read"] : scoped.permissions,
  }));
  window.history.replaceState(null, "", `/estoque/assistente?unidade=${remote.id}`);
  mount(scoped);
  expect(screen.queryByRole("button", { name: C.STOCK_ASSISTANT_CATALOG.top_margin.label })).not.toBeInTheDocument();
  await userEvent.selectOptions(screen.getByLabelText("Unidade"), "0");
  expect(screen.getByRole("button", { name: C.STOCK_ASSISTANT_CATALOG.top_margin.label })).toBeVisible();
});

it("a consulta de mais de 60 dias independe da regra de alerta e não tem ação de escrita", async () => {
  const api = createStockMock(admin());
  const answer = vi.spyOn(api, "assistantAnswer");
  mount(admin(), api);
  await userEvent.click(screen.getByRole("button", { name: "Quais vacinas estão paradas há mais de 60 dias?" }));
  await screen.findByText(/Conta desde a última saída/);
  expect(answer).toHaveBeenCalledWith("idle_over_60d", { unitId });
  expect(window.location.search).toContain("pergunta=idle_over_60d");
  expect(screen.getByRole("link", { name: /Abrir Estoque atual/ }).getAttribute("href")).toContain(unitId);
});
