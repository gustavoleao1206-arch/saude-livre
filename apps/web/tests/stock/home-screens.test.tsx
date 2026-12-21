import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as C from "@sl/contracts";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import * as data from "@/features/stock/data";
import { blankItem, blankReceipt, draftForm } from "@/features/stock/receiving/form";
import { OverviewPage } from "@/features/stock/overview";
import { WorkspaceProvider } from "@/features/stock/workspace/rollout";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { getStockState } from "@/mocks/supplies/stock-state";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { installBrowserMocks } from "../browser-mocks";
import { noteKey, NOTE_SUPPLIER, NOTE_UNIT } from "../support/receipt-note";
import { admin, unitId } from "./fixtures";

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  localStorage.clear();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-12-21T15:00:00Z";
  window.history.replaceState(null, "", "/estoque");
});
function mount(profile: MockProfile = "admin", api = createStockMock(getMockSession(profile)), active = unitId) {
  const session = { ...getMockSession(profile), activeUnitId: active };
  vi.spyOn(data, "createStockData").mockReturnValue(api);
  const all = session.units.map((u) => u.id);
  const view = render(
    <SessionProvider session={session}>
      <WorkspaceProvider units={all} redesign={all}>
        <OverviewPage />
      </WorkspaceProvider>
    </SessionProvider>,
  );
  return { api, session, user: userEvent.setup(), ...view };
}
const vaccines = () => screen.findByRole("region", { name: "Vacinas" });
const names = async () =>
  within(await vaccines())
    .queryAllByRole("button", { name: /sintética/ })
    .filter((b) => !b.closest("details:not([open])"))
    .map((b) => /Hepatite B|Influenza|Tríplice viral/.exec(b.textContent ?? "")?.[0]);
const form = (number = 7001) => {
  const v = blankReceipt(unitId, NOTE_UNIT);
  v.invoice = { ...v.invoice, accessKey: noteKey(number), number, issuerCnpj: NOTE_SUPPLIER };
  v.items = [structuredClone(blankItem), structuredClone(blankItem)];
  return draftForm(v);
};
/** Tira todo o saldo da unidade: a massa fictícia começa com lotes. */
function empty() {
  const db = getStockState(admin());
  db.movements = [];
  db.lots = [];
  db.blocks = [];
}

describe("a lista de vacinas", () => {
  it("abre com a unidade ativa, a busca, uma ação principal e três indicadores", async () => {
    mount();
    expect(await screen.findByRole("heading", { level: 1, name: "Estoque de vacinas" })).toBeVisible();
    expect(screen.getByLabelText("Unidade do estoque")).toHaveDisplayValue("Ponta Verde");
    expect(screen.getByRole("searchbox", { name: /Pesquisar no estoque/ })).toBeVisible();
    expect(screen.getByRole("link", { name: "Nova entrada" })).toHaveAttribute("href", "/estoque/recebimentos/novo");
    await vaccines();
    const strip = screen.getByRole("group", { name: "Indicadores" });
    expect(within(strip).getAllByRole("button")).toHaveLength(3);
    // Uma dose pode estar em mais de um: nada na tela soma os três.
    expect(within(strip).getByRole("button", { name: /A vencer em até 30 dias/ })).toHaveTextContent("100");
    expect(screen.queryByText(/total de doses/i)).toBeNull();
  });
  it("cada indicador filtra a lista, e o segundo clique tira o filtro", async () => {
    const { user } = mount();
    expect(await names()).toEqual(["Hepatite B", "Influenza", "Tríplice viral"]);
    const soon = screen.getByRole("button", { name: /A vencer em até 30 dias/ });
    await user.click(soon);
    expect(soon).toHaveAttribute("aria-pressed", "true");
    expect(await names()).toEqual(["Influenza"]);
    expect(window.location.search).toBe("?filtro=soon");
    await user.click(soon);
    expect(await names()).toHaveLength(3);
    await user.click(screen.getByRole("button", { name: /Reservadas/ }));
    expect(await names()).toEqual(["Tríplice viral"]);
    await user.type(screen.getByRole("searchbox"), "influenza");
    expect(await screen.findByText("Nenhuma vacina encontrada com este filtro.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Limpar filtro e busca" }));
    expect(await names()).toHaveLength(3);
  });
  it("a busca acha pelo lote, e a linha abre a composição sem somar a mesma dose duas vezes", async () => {
    const { user } = mount();
    await vaccines();
    await user.type(screen.getByRole("searchbox"), "DEMO-5");
    await waitFor(async () => expect(await names()).toEqual(["Hepatite B"]));
    const line = within(await vaccines()).getByRole("button", { name: /Hepatite B/ });
    line.focus();
    await user.keyboard("{Enter}");
    const panel = await screen.findByRole("dialog", { name: /Hepatite B/ });
    const composition = within(panel).getByRole("region", { name: "Composição do saldo" });
    const value = (label: string) =>
      Number(within(composition).getByText(label).nextElementSibling!.textContent!.replace(/\D/g, ""));
    const parts = [...composition.querySelectorAll("dl:first-of-type dd")].map((d) =>
      Number(d.textContent!.replace(/\D/g, "")),
    );
    expect(value("Saldo físico")).toBe(200);
    expect(parts.slice(1).reduce((a, b) => a + b, 0)).toBe(parts[0]);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(line).toHaveFocus());
  });
  it("abaixo do mínimo aparece na própria linha", async () => {
    getStockState(admin()).minimums[unitId] = [
      { vaccineId: supplyId(2), minDoses: 5000, idealDoses: null, maxDoses: null } as unknown as C.StockMinimum,
    ];
    mount();
    const line = await screen.findByRole("button", { name: /Hepatite B/ });
    expect(line).toHaveTextContent("Abaixo do mínimo (5000)");
  });
  it("sem saldo fica recolhido, com a contagem, e a busca alcança", async () => {
    const db = getStockState(admin());
    const lots = db.lots.filter((l) => l.product.vaccineId === supplyId(3)).map((l) => l.id);
    db.movements = db.movements.filter((m) => !lots.includes(m.lot.id));
    const { user } = mount();
    expect(await names()).toEqual(["Hepatite B", "Influenza"]);
    // As outras três da massa fictícia nunca tiveram dose.
    expect(screen.getByText("Sem saldo (4)").closest("details")).not.toHaveAttribute("open");
    await user.type(screen.getByRole("searchbox"), "triplice");
    await waitFor(() => expect(screen.getByText("Sem saldo (1)").closest("details")).toHaveAttribute("open"));
    expect(screen.getByRole("button", { name: /Tríplice viral/ })).toBeVisible();
  });
});

describe("nota em conferência", () => {
  it("aparece com as pendências e Continuar, separada do cadastro pendente, e não entra no disponível", async () => {
    const api = createStockMock(admin());
    const before = (await api.center({ unitId, periodDays: "90" })).kpis.quantity.available;
    const draft = await api.createReceiptDraft({ unitId, source: null, fromXml: false, form: form(), pendingCount: 2 });
    mount("admin", api);
    const attention = await screen.findByRole("region", { name: "Precisa de atenção" });
    expect(within(attention).getByRole("heading", { name: /NF 7001 em conferência/ })).toBeVisible();
    expect(within(attention).getByText(/2 itens com pendência de 2/)).toHaveTextContent("ainda não entrou no saldo");
    expect(within(attention).getByRole("link", { name: "Continuar conferência" })).toHaveAttribute(
      "href",
      `/estoque/recebimentos/novo?conferencia=${draft.id}&passo=itens`,
    );
    const strip = screen.getByRole("button", { name: /Disponíveis/ });
    expect(strip).toHaveTextContent(new Intl.NumberFormat("pt-BR").format(before));
  });
  it("quem não pode continuar vê com quem está, sem o botão", async () => {
    const api = createStockMock(admin());
    await api.createReceiptDraft({ unitId, source: null, fromXml: false, form: form(), pendingCount: 2 });
    mount("aplicador");
    expect(await screen.findByText(/^Com /)).toBeVisible();
    expect(screen.queryByRole("link", { name: "Continuar conferência" })).toBeNull();
  });
  it("a falha ao consultar as notas não esconde o saldo", async () => {
    const api = createStockMock(admin());
    const real = api.receiptDrafts.bind(api);
    vi.spyOn(api, "receiptDrafts")
      .mockRejectedValueOnce(new ProblemError(problemFromCode("internal_error")))
      .mockImplementation(real);
    const { user } = mount("admin", api);
    expect(await screen.findByText("Não foi possível consultar as notas em conferência")).toBeVisible();
    expect(await names()).toHaveLength(3);
    await user.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(screen.queryByText("Não foi possível consultar as notas em conferência")).toBeNull());
  });
});

describe("unidade sem dose", () => {
  it("diz isso em uma frase e oferece a entrada", async () => {
    empty();
    mount();
    expect(await screen.findByText("Nenhuma dose nesta unidade")).toBeVisible();
    const list = await vaccines();
    expect(within(list).getByRole("link", { name: "Nova entrada" })).toBeVisible();
    expect(within(list).getByText("Sem saldo (6)")).toBeVisible();
  });
  it("com nota em conferência, a próxima ação é continuar", async () => {
    empty();
    const api = createStockMock(admin());
    await api.createReceiptDraft({ unitId, source: null, fromXml: false, form: form(), pendingCount: 1 });
    mount("admin", api);
    const list = await vaccines();
    expect(await within(list).findByRole("link", { name: "Continuar conferência" })).toBeVisible();
  });
});

describe("perfis e falhas", () => {
  it("o financeiro consulta, sem ver ações de lançamento", async () => {
    mount("financeiro");
    await vaccines();
    expect(screen.queryByRole("link", { name: "Nova entrada" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Movimentar" })).toBeNull();
  });
  it("sem acesso ao estoque, a tela diz isso", async () => {
    mount("recepcao");
    expect(await screen.findByText(/não tem (acesso|permissão)/i)).toBeVisible();
    expect(screen.queryByRole("region", { name: "Vacinas" })).toBeNull();
  });
  it("sem conexão mostra o erro e tenta de novo", async () => {
    const api = createStockMock(admin());
    const real = api.center.bind(api);
    let offline = true;
    vi.spyOn(api, "center").mockImplementation((q) =>
      offline ? Promise.reject(new ProblemError(problemFromCode("internal_error"))) : real(q),
    );
    const { user } = mount("admin", api);
    const alert = await screen.findByRole("alert");
    offline = false;
    await user.click(within(alert.parentElement!).getByRole("button", { name: /Tentar|Recarregar|Atualizar/ }));
    expect(await names()).toHaveLength(3);
  });
  it("a central anterior continua à mão, e dá para voltar", async () => {
    const { user } = mount();
    await vaccines();
    await user.click(screen.getByRole("button", { name: "Mais ações" }));
    await user.click(await screen.findByRole("menuitem", { name: "Usar a central anterior" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Vacinas" })).toBeNull());
    await user.click(await screen.findByRole("button", { name: "Mais ações" }));
    await user.click(await screen.findByRole("menuitem", { name: "Usar a tela nova do estoque" }));
    expect(await vaccines()).toBeVisible();
  });
  it("transferir, dar saída, contar, aprovar e consultar seguem nos menus", async () => {
    const { user } = mount();
    await vaccines();
    await user.click(screen.getByRole("button", { name: "Movimentar" }));
    const moves = (await screen.findAllByRole("menuitem")).map((i) => i.getAttribute("href")?.split("?")[0]);
    expect(moves).toEqual(
      expect.arrayContaining([
        "/estoque/transferencias/enviar",
        "/estoque/transferencias/pedir",
        "/aplicacoes",
        "/estoque/lotes",
        "/estoque/inventarios",
      ]),
    );
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Mais ações" }));
    const more = (await screen.findAllByRole("menuitem")).map((i) => i.getAttribute("href")?.split("?")[0]);
    expect(more).toEqual(
      expect.arrayContaining(["/estoque/saidas", "/estoque/aprovacoes", "/estoque/historico", "/catalogo"]),
    );
  });
});
