import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as C from "@sl/contracts";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import * as catalogData from "@/features/catalog/data";
import * as data from "@/features/stock/data";
import { NewEntryPage } from "@/features/stock/receiving/page";
import { WorkspaceProvider } from "@/features/stock/workspace/rollout";
import * as sessionData from "@/lib/session/data";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { createCatalogMock } from "@/mocks/supplies/catalog";
import { createStockMock } from "@/mocks/supplies/stock";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { installBrowserMocks } from "../browser-mocks";
import { NOTE_SUPPLIER, noteXml, sevenItems, type Note } from "../support/receipt-note";
import { admin, unitId } from "./fixtures";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  localStorage.clear();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-12-21T15:00:00Z";
  window.history.replaceState(null, "", "/estoque/recebimentos/novo");
});
const noConnection = () => new TypeError("Failed to fetch");
const problem = (code: C.ProblemCode, extra = {}) => new ProblemError(problemFromCode(code, extra));

function xmlFile(note: Note) {
  const content = noteXml(note);
  const f = new File([content], `${String(note.number)}.xml`, { type: "text/xml" });
  Object.defineProperty(f, "text", { value: async () => content });
  return f;
}
function mount(profile: MockProfile = "admin", api = createStockMock(getMockSession(profile))) {
  const session = getMockSession(profile);
  vi.spyOn(data, "createStockData").mockReturnValue(api);
  const view = render(
    <SessionProvider session={session}>
      <WorkspaceProvider units={[unitId, session.units[1]?.id ?? ""]} redesign={[unitId, session.units[1]?.id ?? ""]}>
        <NewEntryPage />
      </WorkspaceProvider>
    </SessionProvider>,
  );
  return { api, session, user: userEvent.setup(), ...view };
}
async function upload(...notes: Note[]) {
  fireEvent.change(await screen.findByLabelText("Enviar a nota (XML, PDF ou foto)"), {
    target: { files: notes.map(xmlFile) },
  });
  return screen.findByRole("region", { name: "Itens da nota" });
}
const change = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const rows = () =>
  within(screen.getByRole("region", { name: "Itens da nota" }))
    .getAllByRole("listitem")
    .map((r) => r.querySelector(".font-semibold")?.textContent.replace(/^Item \d+: /, ""));
const step = (name: RegExp) =>
  within(screen.getByRole("navigation", { name: "Etapas da entrada" })).getByRole("button", { name });
const available = async (api: data.StockData) =>
  (await api.center({ unitId, periodDays: "90" })).kpis.quantity.available;
const seven: Note = { number: 7001, items: sevenItems };
const one: Note = { number: 7100, items: [sevenItems[0]!] };

/** Da lista à revisão, com o que a chegada pede. */
async function review(user: ReturnType<typeof userEvent.setup>) {
  await user.click(step(/Revisão/));
  await screen.findByRole("region", { name: "Resumo da entrada" });
  change("Temperatura (°C)", "5");
  change("Justificativa do recebimento sem pedido", "Conferência sintética sem pedido");
  await user.click(screen.getByLabelText(/Conferi os dados e confirmo a entrada em/));
}

describe("a nota de sete itens", () => {
  it("o filtro mostra exatamente os dois itens sem unidade definida, e nada entrou no saldo", async () => {
    const { api, user } = mount();
    const before = await available(api);
    const create = vi.spyOn(api, "createReceipt");
    await upload(seven);
    await screen.findByText("5 de 7 itens");
    expect(rows()).toHaveLength(7);
    await user.click(screen.getByRole("button", { name: "Sem unidade definida 2" }));
    expect(rows()).toEqual(["VACINA SINTETICA TRES", "VACINA SINTETICA QUATRO SERINGA PREENCHIDA"]);
    // O insumo da nota foi para os insumos, e a nota de dois lotes mostra quantos são e o que vence antes.
    await user.click(screen.getByRole("button", { name: "Todos 7" }));
    expect(screen.getByText("2 lotes")).toBeVisible();
    expect(screen.getByText("próxima validade 31/03/2099")).toBeVisible();
    expect(create).not.toHaveBeenCalled();
    expect(await available(api)).toBe(before);
    await waitFor(async () =>
      expect((await api.receiptDrafts({ unitId })).items[0]).toMatchObject({ itemCount: 7, pendingCount: 2 }),
    );
  });
  it("corrige item a item, revisa e confirma: o saldo só muda depois da resposta", async () => {
    const { api, user } = mount();
    const before = await available(api);
    const create = vi.spyOn(api, "createReceipt");
    await upload(seven);
    await screen.findByText("5 de 7 itens");
    await user.click(screen.getByRole("button", { name: "Próxima pendência" }));
    const panel = await screen.findByRole("dialog", { name: "VACINA SINTETICA TRES" });
    expect(within(panel).getByText('A nota usa "UN". Diga se é embalagem, frasco ou dose.')).toBeVisible();
    expect(within(panel).getByText("Doses a calcular: falta a unidade.")).toBeVisible();
    await user.click(within(panel).getByRole("radio", { name: /^Dose/ }));
    // Definida a unidade, as doses do lote vêm da nota.
    expect(within(panel).getByLabelText("Doses")).toHaveValue(10);
    expect(within(panel).getByText("Item conferido")).toBeVisible();
    await user.click(within(panel).getByRole("button", { name: "Próxima pendência" }));
    const fourth = await screen.findByRole("dialog", { name: /QUATRO/ });
    await user.click(within(fourth).getByRole("radio", { name: /^Embalagem/ }));
    expect(within(fourth).getByLabelText("Doses")).toHaveValue(50);
    // Trocar a unidade refaz as doses que ninguém digitou.
    await user.click(within(fourth).getByRole("radio", { name: /^Frasco/ }));
    expect(within(fourth).getByLabelText("Doses")).toHaveValue(5);
    await user.click(within(fourth).getByRole("button", { name: "Revisar entrada" }));
    await screen.findByRole("region", { name: "Resumo da entrada" });
    expect(screen.getByText("7 de 7")).toBeVisible();
    expect(screen.getByText("79 doses")).toBeVisible();
    await review(user);
    expect(await available(api)).toBe(before);
    // A consulta seguinte da lista demora: a nota que entrou não pode aparecer como se ainda esperasse.
    const read = api.receiptDrafts.bind(api);
    let answer = () => {};
    const slow = new Promise<void>((resolve) => (answer = resolve));
    vi.spyOn(api, "receiptDrafts").mockImplementation((q) => slow.then(() => read(q)));
    await user.click(screen.getByRole("button", { name: "Confirmar entrada" }));
    expect(await screen.findByText("Entrada confirmada")).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Continuar conferência" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Conferir próxima nota/ })).toBeNull();
    answer();
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]![0]).toMatchObject({ unitId, supplierId: supplyId(201), arrivalTemperatureC: 5 });
    expect(create.mock.calls[0]![0].items.map((i) => i.commercialUnit)).toEqual([
      "pack",
      "vial",
      "dose",
      "vial",
      "dose",
      "pack",
    ]);
    expect(await available(api)).toBe(before + 79);
    expect((await api.receiptDrafts({ unitId })).items).toEqual([]);
    expect(await screen.findByText("Nenhuma nota esperando conferência.")).toBeVisible();
  });
});

describe("os cadastros que os campos consultam", () => {
  const withCatalog = (change: Partial<catalogData.CatalogData>, profile: MockProfile = "admin") => {
    const catalog = { ...createCatalogMock(getMockSession(profile)), ...change };
    vi.spyOn(catalogData, "createCatalogData").mockReturnValue(catalog);
    return catalog;
  };
  const openItem = async (user: ReturnType<typeof userEvent.setup>, title: RegExp) => {
    await user.click(
      within(screen.getByRole("region", { name: "Itens da nota" })).getByRole("button", { name: title }),
    );
    return screen.findByRole("dialog", { name: title });
  };
  it("carregando e falha dizem o que houve, e tentar de novo não perde a conferência", async () => {
    let fail = true;
    const real = createCatalogMock(admin());
    withCatalog({
      listProducts: async (q) => {
        if (fail) throw noConnection();
        return real.listProducts(q);
      },
    });
    const { user } = mount();
    await upload(one);
    // A lista dos itens já diz que é a consulta que falhou, e não que falta apresentação.
    expect(await screen.findByText(/Não foi possível carregar as apresentações de vacina/)).toBeVisible();
    const panel = await openItem(user, /VACINA SINTETICA UM/);
    const field = within(panel).getByLabelText("Apresentação que chegou");
    expect(field).toHaveDisplayValue("Lista indisponível");
    expect(within(panel).getByText(/Não foi possível carregar as apresentações/)).toBeVisible();
    // O que a pessoa já preencheu fica.
    fireEvent.change(within(panel).getByLabelText("Quantidade da nota"), { target: { value: "2" } });
    fireEvent.change(within(panel).getByLabelText("Lote 1"), { target: { value: "outro-1" } });
    fail = false;
    await user.click(within(panel).getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(field).not.toHaveDisplayValue("Lista indisponível"));
    expect(within(panel).getByLabelText("Lote 1")).toHaveValue("OUTRO-1");
    await waitFor(() => expect(field).toHaveValue(supplyId(101)));
    expect(screen.queryByText(/Não foi possível carregar as apresentações/)).toBeNull();
  });
  it("sem acesso é diferente de falha: não oferece tentar de novo", async () => {
    withCatalog({ listProducts: () => Promise.reject(problem("access.forbidden")) });
    const { user } = mount();
    await upload(one);
    const panel = await openItem(user, /VACINA SINTETICA UM/);
    expect(within(panel).getByText(/Seu perfil não tem acesso às apresentações/)).toBeVisible();
    expect(within(panel).queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });
  it("sem nenhum cadastro, a tela diz isso e cadastra dali, sem sair da conferência", async () => {
    const { user, api } = mount();
    getSuppliesStore(admin()).products.splice(0);
    await upload(one);
    const panel = await openItem(user, /VACINA SINTETICA UM/);
    expect(await within(panel).findByText("Ainda não há apresentação de vacina cadastrada.")).toBeVisible();
    expect(within(panel).getByLabelText("Apresentação que chegou")).toHaveDisplayValue("Nenhum cadastro");
    fireEvent.change(within(panel).getByLabelText("Lote 1"), { target: { value: "GUARDADO" } });
    await user.click(within(panel).getByRole("button", { name: "Cadastrar apresentação" }));
    const form = await screen.findByRole("dialog", { name: "Cadastrar apresentação" });
    // A conversão não é presumida: quem cadastra informa.
    expect(await within(form).findByLabelText(/Doses por frasco/)).toHaveValue(null);
    expect(within(form).getByLabelText(/GTIN/)).toHaveValue("7891234567895");
    await user.selectOptions(within(form).getByLabelText(/^Vacina/), supplyId(1));
    fireEvent.change(within(form).getByLabelText(/^Fabricante(?! na)/), { target: { value: "Laboratório Novo" } });
    fireEvent.change(within(form).getByLabelText(/Nome comercial/), { target: { value: "Marca Nova" } });
    fireEvent.change(within(form).getByLabelText(/Doses por frasco/), { target: { value: "1" } });
    fireEvent.change(within(form).getByLabelText(/Frascos por embalagem/), { target: { value: "5" } });
    fireEvent.change(within(form).getByLabelText(/Registro/), { target: { value: "1234567890555" } });
    await user.click(within(form).getByRole("button", { name: /Salvar|Cadastrar/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Cadastrar apresentação" })).toBeNull());
    const after = await screen.findByRole("dialog", { name: /VACINA SINTETICA UM/ });
    expect(within(after).getByLabelText("Lote 1")).toHaveValue("GUARDADO");
    expect(within(after).getByLabelText("Apresentação que chegou")).toHaveDisplayValue(/Marca Nova/);
    expect(within(after).getByText(/2 embalagem × 5 doses/)).toBeVisible();
    expect((await api.receipts({ unitId })).items.some((r) => r.invoiceNumber === one.number)).toBe(false);
  });
  it("quem não gere o catálogo recebe o caminho certo, sem botão que não funciona", async () => {
    const { user } = mount("aplicador");
    getSuppliesStore(admin()).products.splice(0);
    await upload(one);
    const panel = await openItem(user, /VACINA SINTETICA UM/);
    expect(await within(panel).findByText(/Peça o cadastro a quem gere o catálogo da rede/)).toBeVisible();
    expect(within(panel).queryByRole("button", { name: "Cadastrar apresentação" })).toBeNull();
  });
  it("sem fornecedor cadastrado, as apresentações são procuradas do mesmo jeito", async () => {
    const { api, user } = mount();
    const match = vi.spyOn(api, "matchReceiptItems");
    await upload({ ...one, issuer: "44333222000100" });
    await waitFor(() => expect(match).toHaveBeenCalled());
    expect(match.mock.calls[0]![0].supplierId).toBeNull();
    await screen.findByText("1 de 1 itens");
    await user.click(step(/Nota/));
    expect(await screen.findByText("Fornecedor sem cadastro")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Cadastrar fornecedor" }));
    expect(await screen.findByRole("dialog", { name: "Cadastrar fornecedor" })).toBeVisible();
  });
  it("a falha dos insumos ou dos equipamentos não trava as vacinas", async () => {
    withCatalog({ listConsumables: () => Promise.reject(noConnection()) });
    mount();
    await upload(one);
    expect(await screen.findByText("1 de 1 itens")).toBeVisible();
  });
});

describe("confirmação", () => {
  it("dois cliques seguidos fazem uma entrada só", async () => {
    const { api, user } = mount();
    const create = vi.spyOn(api, "createReceipt");
    await upload(one);
    await screen.findByText("1 de 1 itens");
    await review(user);
    const button = screen.getByRole("button", { name: "Confirmar entrada" });
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.submit(button.closest("form")!);
    await screen.findByText("Entrada confirmada");
    expect(create).toHaveBeenCalledOnce();
  });
  it("sem resposta, repetir manda a mesma chave e não lança duas vezes", async () => {
    const { api, user } = mount();
    const before = await available(api);
    const real = api.createReceipt.bind(api);
    let lost = true;
    const create = vi.spyOn(api, "createReceipt").mockImplementation(async (input, key) => {
      const done = await real(input, key);
      // A entrada foi registrada, mas a resposta se perdeu no caminho.
      if (lost) {
        lost = false;
        throw noConnection();
      }
      return done;
    });
    await upload(one);
    await screen.findByText("1 de 1 itens");
    await review(user);
    await user.click(screen.getByRole("button", { name: "Confirmar entrada" }));
    expect(await screen.findByText(/a entrada pode ter sido registrada/)).toBeVisible();
    expect(screen.queryByText("Entrada confirmada")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Confirmar entrada" }));
    await screen.findByText("Entrada confirmada");
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0]![1]).toBeTruthy();
    expect(create.mock.calls[1]![1]).toBe(create.mock.calls[0]![1]);
    expect(await available(api)).toBe(before + 20);
  });
  it("a recusa da API volta para a tela, com o que foi preenchido, e leva ao campo", async () => {
    const { api, user } = mount();
    vi.spyOn(api, "createReceipt").mockRejectedValueOnce(
      problem("validation_failed", {
        errors: [{ path: "items.0.lots.0.lotNumber", message: "Lote recolhido pela Anvisa" }],
      }),
    );
    await upload(one);
    await screen.findByText("1 de 1 itens");
    await review(user);
    await user.click(screen.getByRole("button", { name: "Confirmar entrada" }));
    const panel = await screen.findByRole("dialog", { name: /VACINA SINTETICA UM/ });
    expect(within(panel).getByText("Lote recolhido pela Anvisa")).toBeVisible();
    await waitFor(() => expect(within(panel).getByLabelText("Lote 1")).toHaveFocus());
    expect(within(panel).getByLabelText("Lote 1")).toHaveValue("UMA-1");
  });
  it("a nota que outra pessoa já lançou aparece como lançada, sem repetir", async () => {
    const { api, user } = mount();
    const before = await available(api);
    vi.spyOn(api, "createReceipt").mockRejectedValue(problem("stock.receipt_duplicate", { existingId: supplyId(900) }));
    await upload(one);
    await screen.findByText("1 de 1 itens");
    await review(user);
    await user.click(screen.getByRole("button", { name: "Confirmar entrada" }));
    expect(await screen.findByText("A NF 7100 já tinha dado entrada")).toBeVisible();
    expect(screen.getByRole("link", { name: "Ver recebimento" })).toHaveAttribute(
      "href",
      `/estoque/recebimentos/${supplyId(900)}`,
    );
    expect(await available(api)).toBe(before);
  });
  it("com pendência, o botão fica fechado e cada linha leva ao campo que resolve", async () => {
    const { user } = mount();
    await upload(seven);
    await screen.findByText("5 de 7 itens");
    await user.click(step(/Revisão/));
    expect(await screen.findByText("4 pendências impedem a entrada")).toBeVisible();
    expect(screen.getByRole("button", { name: "Confirmar entrada" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /Informe a temperatura de chegada/ }));
    await waitFor(() => expect(screen.getByLabelText("Temperatura (°C)")).toHaveFocus());
    await user.click(screen.getByRole("button", { name: /Item 4/ }));
    const panel = await screen.findByRole("dialog", { name: /QUATRO/ });
    await waitFor(() => expect(within(panel).getByRole("radio", { name: /^Embalagem/ })).toHaveFocus());
    expect(within(panel).getByRole("radio", { name: /^Embalagem/ })).not.toBeChecked();
    // Fechar devolve o foco à linha do item.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toHaveAttribute("data-line", "items:4"));
  });
});

describe("guardar e continuar", () => {
  it("o que foi preenchido fica guardado e volta igual, sem a confirmação", async () => {
    const { user, api } = mount();
    await upload(seven);
    await screen.findByText("5 de 7 itens");
    await user.click(screen.getByRole("button", { name: "Próxima pendência" }));
    const panel = await screen.findByRole("dialog", { name: "VACINA SINTETICA TRES" });
    await user.click(within(panel).getByRole("radio", { name: /^Dose/ }));
    await user.click(within(panel).getByRole("button", { name: "Voltar à lista" }));
    await user.click(screen.getByRole("button", { name: /Notas em conferência/ }));
    // Voltou antes do salvamento automático: a lista espera o último envio.
    expect(await screen.findByText(/1 item com pendência de 7/)).toBeVisible();
    expect((await api.receiptDrafts({ unitId })).items[0]).toMatchObject({ pendingCount: 1 });
    await user.click(screen.getByRole("button", { name: "Continuar conferência" }));
    expect(await screen.findByText("6 de 7 itens")).toBeVisible();
  });
  it("sem conexão, a nota segue na tela e avisa; quando volta, é guardada", async () => {
    const api = createStockMock(admin());
    const real = api.createReceiptDraft.bind(api);
    let offline = true;
    vi.spyOn(api, "createReceiptDraft").mockImplementation((input) =>
      offline ? Promise.reject(noConnection()) : real(input),
    );
    const { user } = mount("admin", api);
    await upload(one);
    expect(await screen.findByText("Ainda não guardada")).toBeVisible();
    expect(screen.getByText("VACINA SINTETICA UM CX C/10")).toBeVisible();
    offline = false;
    await user.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Guardada")).toBeVisible();
    expect((await api.receiptDrafts({ unitId })).items).toHaveLength(1);
    await waitFor(() => expect(window.location.search).toMatch(/conferencia=[0-9a-f-]{36}/));
  });
  it("sair sem conexão não perde o que foi digitado: a lista avisa, e a nota volta dali", async () => {
    const { api, user } = mount();
    await upload(one);
    await screen.findByText("1 de 1 itens");
    await screen.findByText("Guardada");
    const real = api.updateReceiptDraft.bind(api);
    let offline = true;
    const update = vi
      .spyOn(api, "updateReceiptDraft")
      .mockImplementation((id, input) => (offline ? Promise.reject(noConnection()) : real(id, input)));
    await user.click(step(/Revisão/));
    change("Temperatura (°C)", "6");
    await user.click(screen.getByRole("button", { name: /Notas em conferência/ }));
    expect(await screen.findByText("Parte ainda não guardada: está só nesta aba.")).toBeVisible();
    // Fechar a aba perguntaria antes.
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    // Nem a leitura da nota é preciso: ela volta da memória.
    vi.spyOn(api, "receiptDraft").mockRejectedValue(noConnection());
    await user.click(screen.getByRole("button", { name: "Continuar conferência" }));
    await user.click(await waitFor(() => step(/Revisão/)));
    expect(screen.getByLabelText("Temperatura (°C)")).toHaveValue(6);
    offline = false;
    expect(await screen.findByText("Guardada")).toBeVisible();
    expect(update.mock.lastCall![1].form.arrivalTemperatureC).toBe(6);
    await user.click(screen.getByRole("button", { name: /Notas em conferência/ }));
    await screen.findByRole("button", { name: "Continuar conferência" });
    expect(screen.queryByText(/ainda não guardada/)).toBeNull();
  });
  it("duas notas sem conexão: as duas ficam na aba, mesmo saindo do módulo, e nenhuma toma o lugar da outra", async () => {
    const api = createStockMock(admin());
    const real = api.createReceiptDraft.bind(api);
    let offline = true;
    vi.spyOn(api, "createReceiptDraft").mockImplementation((input, key) =>
      offline ? Promise.reject(noConnection()) : real(input, key),
    );
    const first = mount("admin", api);
    await upload(one, { ...one, number: 7101 });
    expect(await screen.findByText(/Lida, mas ainda não guardada/)).toBeVisible();
    await screen.findByText("Ainda não guardada");
    // Sai pelo menu do sistema e volta depois.
    first.unmount();
    window.history.replaceState(null, "", "/estoque/recebimentos/novo");
    const { user } = mount("admin", api);
    expect(await screen.findByText("NF 7100 · ainda não guardada")).toBeVisible();
    expect(screen.getByText("NF 7101 · ainda não guardada")).toBeVisible();
    offline = false;
    for (const number of [7101, 7100]) {
      const row = screen.getByText(`NF ${String(number)} · ainda não guardada`).closest("article")!;
      await user.click(within(row).getByRole("button", { name: "Continuar" }));
      expect(await screen.findByRole("heading", { name: new RegExp(`NF ${String(number)}`) })).toBeVisible();
      await screen.findByText("Guardada");
      await user.click(screen.getByRole("button", { name: /Notas em conferência/ }));
      await screen.findByRole("heading", { name: /Notas em conferência/ });
    }
    expect((await api.receiptDrafts({ unitId })).items.map((d) => d.invoiceNumber).sort()).toEqual([7100, 7101]);
    expect(screen.queryByText(/ainda não guardada/)).toBeNull();
  });
  it("o que a API recusou guardar é dito com o motivo", async () => {
    const { api, user } = mount();
    await upload(one);
    await screen.findByText("Guardada");
    const real = api.updateReceiptDraft.bind(api);
    const update = vi
      .spyOn(api, "updateReceiptDraft")
      .mockRejectedValue(problem("validation_failed", { errors: [{ path: "form.x", message: "Texto longo demais" }] }));
    await user.click(step(/Revisão/));
    change("Temperatura (°C)", "6");
    expect(await screen.findByText(/não pôde ser guardada.*Texto longo demais/)).toBeVisible();
    update.mockImplementation(real);
    await user.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Guardada")).toBeVisible();
    expect(screen.queryByText(/não pôde ser guardada/)).toBeNull();
  });
  it("alterada em outra tela: não sobrescreve e abre a mais nova", async () => {
    const { api, user } = mount();
    await upload(seven);
    await screen.findByText("5 de 7 itens");
    const [summary] = (await api.receiptDrafts({ unitId })).items;
    const other = await api.receiptDraft(summary!.id);
    await api.updateReceiptDraft(other.id, {
      version: other.version,
      form: { ...other.form, withoutOrderReason: "Escrito na outra tela" },
      pendingCount: 2,
    });
    await user.click(step(/Revisão/));
    change("Temperatura (°C)", "6");
    expect(await screen.findByText(/foi alterada em outra tela/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Abrir a versão mais nova" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Justificativa do recebimento sem pedido")).toHaveValue("Escrito na outra tela"),
    );
    expect(screen.getByLabelText("Temperatura (°C)")).toHaveValue(null);
  });
  it("descartar pede confirmação e não mexe no saldo", async () => {
    const { api, user } = mount();
    const before = await available(api);
    await upload(one);
    await screen.findByText("1 de 1 itens");
    await user.click(screen.getByRole("button", { name: "Opções da conferência" }));
    await user.click(await screen.findByRole("menuitem", { name: "Descartar conferência" }));
    await user.click(await screen.findByRole("button", { name: "Descartar" }));
    expect(await screen.findByText("Conferência descartada. O estoque não mudou.")).toBeVisible();
    expect((await api.receiptDrafts({ unitId })).items).toEqual([]);
    expect(await available(api)).toBe(before);
  });
  it("a mesma nota enviada de novo abre a conferência que já existe", async () => {
    const { api, user } = mount();
    await upload(seven);
    await screen.findByText("5 de 7 itens");
    await user.click(screen.getByRole("button", { name: /Notas em conferência/ }));
    await upload(seven);
    expect(await screen.findByText(/já estava em conferência/)).toBeVisible();
    expect((await api.receiptDrafts({ unitId })).items).toHaveLength(1);
  });
  it("vários arquivos: cada um tem o seu resultado, e o repetido é dito", async () => {
    const { api } = mount();
    await upload(one, { ...one, number: 7101 }, one);
    expect(await screen.findByText(/Repetida entre os arquivos enviados/)).toBeVisible();
    expect((await api.receiptDrafts({ unitId })).items.map((d) => d.invoiceNumber).sort()).toEqual([7100, 7101]);
  });
});

describe("unidade e perfis", () => {
  it("trocar de unidade fecha a conferência, que fica guardada na unidade dela", async () => {
    const { api, session, user } = mount();
    const second = session.units[1]!;
    await upload(seven);
    await screen.findByText("5 de 7 itens");
    const link = window.location.search;
    // O sistema troca a unidade ativa: a tela não leva a nota de uma para a outra.
    const next = { ...getMockSession("admin"), activeUnitId: second.id };
    const other = createStockMock(next);
    vi.spyOn(data, "createStockData").mockReturnValue(other);
    vi.spyOn(sessionData, "changeActiveUnit").mockResolvedValue({ ...session });
    window.dispatchEvent(new Event("unit-did-change"));
    await waitFor(() => expect(window.location.search).toBe(""));
    expect((await api.receiptDrafts({ unitId })).items).toHaveLength(1);
    expect((await other.receiptDrafts({ unitId: second.id })).items).toEqual([]);
    expect(link).toContain("conferencia=");
    void user;
  });
  it("o link de uma nota de outra unidade oferece a troca, sem abrir na unidade errada", async () => {
    const session = admin();
    const second = { ...session, activeUnitId: session.units[1]!.id };
    const api = createStockMock(second);
    vi.spyOn(data, "createStockData").mockReturnValue(api);
    const first = mount("admin", createStockMock(session));
    await upload(one);
    await screen.findByText("1 de 1 itens");
    const [d] = (await first.api.receiptDrafts({ unitId })).items;
    first.unmount();
    window.history.replaceState(null, "", `/estoque/recebimentos/novo?conferencia=${d!.id}&passo=itens`);
    vi.spyOn(data, "createStockData").mockReturnValue(api);
    render(
      <SessionProvider session={second}>
        <WorkspaceProvider units={[second.activeUnitId]} redesign={[second.activeUnitId]}>
          <NewEntryPage />
        </WorkspaceProvider>
      </SessionProvider>,
    );
    expect(await screen.findByText("Esta nota é de Ponta Verde")).toBeVisible();
    expect(screen.getByRole("button", { name: "Trocar para Ponta Verde" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Itens da nota" })).toBeNull();
  });
  it("a recepção não abre a entrada", async () => {
    mount("recepcao");
    expect(await screen.findByText(/não tem (acesso|permissão)/i)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Enviar a nota" })).toBeNull();
  });
  it("quem aplica confere e confirma sem ver custo de aquisição", async () => {
    const { api, user } = mount("aplicador");
    const create = vi.spyOn(api, "createReceipt");
    await upload(one);
    await screen.findByText("1 de 1 itens");
    await user.click(within(screen.getByRole("region", { name: "Itens da nota" })).getByRole("button", { name: /UM/ }));
    const panel = await screen.findByRole("dialog", { name: /UM/ });
    await user.click(within(panel).getByText("Valores, despesas e tributos"));
    expect(within(panel).queryByText(/Custo por dose|Custo de aquisição/)).toBeNull();
    await user.click(within(panel).getByRole("button", { name: "Voltar à lista" }));
    await review(user);
    await user.click(screen.getByRole("button", { name: "Confirmar entrada" }));
    await screen.findByText("Entrada confirmada");
    expect(create).toHaveBeenCalledOnce();
  });
  it("a conferência de outra pessoa aparece, mas só quem pode continua", async () => {
    const boss = createStockMock(admin());
    const first = mount("admin", boss);
    await upload(one);
    await screen.findByText("1 de 1 itens");
    const [d] = (await boss.receiptDrafts({ unitId })).items;
    first.unmount();
    window.history.replaceState(null, "", "/estoque/recebimentos/novo");
    const second = mount("aplicador");
    expect(await screen.findByText(/NF 7100/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Continuar conferência" })).toBeNull();
    expect(screen.queryByText(/300,00/)).toBeNull();
    second.unmount();
    window.history.replaceState(null, "", `/estoque/recebimentos/novo?conferencia=${d!.id}`);
    mount("aplicador");
    expect(await screen.findByText("Você não pode abrir esta conferência")).toBeVisible();
  });
});

const open = async (user: ReturnType<typeof userEvent.setup>, name = /UM/) => {
  await user.click(within(screen.getByRole("region", { name: "Itens da nota" })).getByRole("button", { name }));
  return screen.findByRole("dialog", { name });
};
describe("a tela não decide sozinha nem esconde o que decidiu", () => {
  it("a unidade da última entrada aparece como sugestão, e só vale com o toque da pessoa", async () => {
    const api = createStockMock(admin());
    const real = api.matchReceiptItems.bind(api);
    vi.spyOn(api, "matchReceiptItems").mockImplementation(async (input) => {
      const answer = await real(input);
      return {
        ...answer,
        items: answer.items.map((i, n) => (input.items.length === 7 && n === 2 ? { ...i, commercialUnit: "dose" } : i)),
      };
    });
    const { user } = mount("admin", api);
    await upload(seven);
    await screen.findByText("5 de 7 itens");
    const panel = await open(user, /TRES/);
    expect(within(panel).getByText(/Na última entrada deste código, era/)).toBeVisible();
    expect(within(panel).getByText("Doses a calcular: falta a unidade.")).toBeVisible();
    await user.click(within(panel).getByRole("button", { name: "Usar dose" }));
    expect(within(panel).getByRole("radio", { name: /^Dose/ })).toBeChecked();
    expect(within(panel).getByLabelText("Doses")).toHaveValue(10);
    expect(within(panel).getByText("Item conferido")).toBeVisible();
    expect(within(panel).queryByRole("button", { name: "Usar dose" })).toBeNull();
  });
  it("item tirado da entrada fica à vista e volta como estava", async () => {
    const { user } = mount();
    await upload(seven);
    await screen.findByText("5 de 7 itens");
    const panel = await open(user, /TRES/);
    fireEvent.change(within(panel).getByLabelText("Lote 1"), { target: { value: "digitado-9" } });
    await user.click(within(panel).getByRole("button", { name: "Tirar o item da entrada" }));
    expect(await screen.findByText("5 de 6 itens")).toBeVisible();
    const back = screen.getByRole("button", { name: /^Pôr de volta: Item 3/ });
    await waitFor(() => expect(back).toHaveFocus());
    await user.click(back);
    expect(await screen.findByText("5 de 7 itens")).toBeVisible();
    expect(screen.queryByText("Fora da entrada")).toBeNull();
    expect(within(await open(user, /TRES/)).getByLabelText("Lote 1")).toHaveValue("DIGITADO-9");
  });
  it("quantidade diferente da nota é avisada no item, na lista e na revisão, sem travar", async () => {
    const { user } = mount();
    await upload(one);
    await screen.findByText("1 de 1 itens");
    const panel = await open(user);
    fireEvent.change(within(panel).getByLabelText("Quantidade da nota"), { target: { value: "3" } });
    expect(within(panel).getByText(/A nota traz 2 CX\. Confira a quantidade\./)).toBeVisible();
    await user.click(within(panel).getByRole("button", { name: "Voltar à lista" }));
    expect(await screen.findByText("na entrada: 3")).toBeVisible();
    await user.click(step(/Revisão/));
    expect(await screen.findByText("Item 1: a nota traz 2 CX e a entrada, 3.")).toBeVisible();
  });
  it("temperatura fora da faixa: o resultado diz que as doses entraram bloqueadas", async () => {
    const { user } = mount();
    await upload(one);
    await screen.findByText("1 de 1 itens");
    await review(user);
    change("Temperatura (°C)", "15");
    await user.click(screen.getByRole("button", { name: "Confirmar entrada" }));
    await screen.findByText("Entrada confirmada");
    expect(screen.getByText("20 doses bloqueadas")).toBeVisible();
    expect(screen.queryByText(/liberada/)).toBeNull();
  });
  it("o erro some quando a pessoa corrige o que ele apontava", async () => {
    const { api, user } = mount();
    vi.spyOn(api, "createReceipt").mockRejectedValueOnce(
      problem("validation_failed", {
        errors: [{ path: "items.0.lots.0.lotNumber", message: "Lote recolhido pela Anvisa" }],
      }),
    );
    await upload(one);
    await screen.findByText("1 de 1 itens");
    await user.click(step(/Revisão/));
    change("Temperatura (°C)", "5");
    change("Justificativa do recebimento sem pedido", "Conferência sintética sem pedido");
    await user.click(screen.getByRole("button", { name: "Confirmar entrada" }));
    expect(await screen.findByText("Marque para confirmar a entrada")).toBeVisible();
    await user.click(screen.getByLabelText(/Conferi os dados e confirmo a entrada em/));
    expect(screen.queryByText("Marque para confirmar a entrada")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Confirmar entrada" }));
    const panel = await screen.findByRole("dialog", { name: /UM/ });
    expect(within(panel).getByText("Lote recolhido pela Anvisa")).toBeVisible();
    fireEvent.change(within(panel).getByLabelText("Lote 1"), { target: { value: "OUTRO-2" } });
    expect(within(panel).queryByText("Lote recolhido pela Anvisa")).toBeNull();
  });
  it("com a busca das apresentações em andamento, a entrada espera; o painel aberto segue no mesmo item", async () => {
    const api = createStockMock(admin());
    const real = api.matchReceiptItems.bind(api);
    let answer = () => {};
    const slow = new Promise<void>((resolve) => (answer = resolve));
    vi.spyOn(api, "matchReceiptItems").mockImplementation((input) => slow.then(() => real(input)));
    const { user } = mount("admin", api);
    await upload(seven);
    await user.click(step(/Revisão/));
    expect(await screen.findByText(/ainda estão sendo procuradas/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Confirmar entrada" })).toBeDisabled();
    await user.click(step(/Itens/));
    // O sexto item é um insumo: a busca o tira das vacinas, e o sétimo, aberto no painel, muda de posição.
    const seventh = screen.getAllByRole("button", { name: /VACINA SINTETICA UM/ })[1]!;
    await user.click(seventh);
    const panel = await screen.findByRole("dialog", { name: /VACINA SINTETICA UM/ });
    expect(within(panel).getByLabelText("Lote 1")).toHaveValue("UMA-3");
    answer();
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByText("Item conferido")).toBeVisible());
    expect(within(screen.getByRole("dialog")).getByLabelText("Lote 1")).toHaveValue("UMA-3");
    expect(screen.getByRole("dialog")).toHaveTextContent("Item 7 de 7");
    await user.keyboard("{Escape}");
    await user.click(step(/Revisão/));
    await waitFor(() => expect(screen.queryByText(/ainda estão sendo procuradas/)).toBeNull());
  });
});

describe("o que já existia continua na conferência", () => {
  it("leitor: confere o lote da nota e avisa a validade diferente", async () => {
    const { user } = mount();
    // O código de barras traz o ano com dois dígitos.
    await upload({
      ...one,
      items: [{ ...sevenItems[0]!, quantity: 1, lots: [{ number: "UMA-1", quantity: 1, expiresOn: "2030-06-30" }] }],
    });
    await screen.findByText("1 de 1 itens");
    const panel = await open(user);
    await user.click(within(panel).getByRole("button", { name: "Conferir com o leitor" }));
    const reader = within(panel).getByLabelText("Código do frasco ou da caixa");
    fireEvent.change(reader, { target: { value: "(01)07891234567895(17)300630(10)UMA-1" } });
    fireEvent.keyDown(reader, { key: "Enter" });
    expect(await within(panel).findByText("Lote UMA-1 conferido pelo leitor.")).toBeVisible();
    expect(within(panel).getByText("Conferido pelo leitor")).toBeVisible();
    fireEvent.change(within(panel).getByLabelText("Código do frasco ou da caixa"), {
      target: { value: "(01)07891234567895(17)290630(10)UMA-1" },
    });
    fireEvent.keyDown(within(panel).getByLabelText("Código do frasco ou da caixa"), { key: "Enter" });
    expect(await within(panel).findByText(/A validade do código .* é diferente da nota/)).toBeVisible();
    expect(within(panel).queryByText("Conferido pelo leitor")).toBeNull();
  });
  it("retenção, bonificação e recusa chegam à entrada", async () => {
    const { api, user } = mount();
    const create = vi.spyOn(api, "createReceipt");
    await upload(one);
    await screen.findByText("1 de 1 itens");
    const panel = await open(user);
    await user.click(within(panel).getAllByLabelText(/Reter este lote/)[0]!);
    expect(within(panel).getByText(/informe o motivo da retenção/)).toBeVisible();
    fireEvent.change(within(panel).getByLabelText("Motivo da retenção"), { target: { value: "Caixa amassada" } });
    await user.click(within(panel).getByLabelText(/Bonificação ou doação/));
    await user.click(within(panel).getByRole("button", { name: "Voltar à lista" }));
    await user.click(screen.getByText("Alguma vacina foi recusada na porta?"));
    await user.click(screen.getByRole("button", { name: "Registrar recusa" }));
    await user.selectOptions(screen.getByLabelText("Apresentação recusada"), supplyId(102));
    await user.selectOptions(screen.getByLabelText("Motivo da recusa"), "temperature");
    await user.selectOptions(screen.getByLabelText("Unidade da recusa"), "vial");
    change("Quantidade recusada", "2");
    await user.click(step(/Revisão/));
    change("Temperatura (°C)", "5");
    change("Justificativa da bonificação ou doação", "Doação sintética do fornecedor");
    expect(screen.getByText("Lote UMA-1 retido: Caixa amassada")).toBeVisible();
    await user.click(screen.getByLabelText(/Conferi os dados e confirmo a entrada em/));
    await user.click(screen.getByRole("button", { name: "Confirmar entrada" }));
    await screen.findByText("Entrada confirmada");
    expect(screen.getByText(/10 doses liberadas · 10 doses bloqueadas/)).toBeVisible();
    const sent = create.mock.calls[0]![0];
    expect(sent.items[0]).toMatchObject({ isBonus: true });
    expect(sent.items[0]!.lots[0]).toMatchObject({ holdReason: "Caixa amassada" });
    expect(sent.refusals).toEqual([
      expect.objectContaining({ productId: supplyId(102), commercialUnit: "vial", quantity: 2, reason: "temperature" }),
    ]);
  });
  it("o item vira insumo e volta a ser vacina, sem perder a ligação com a nota", async () => {
    const { user } = mount();
    await upload(one);
    await screen.findByText("1 de 1 itens");
    const panel = await open(user);
    await user.click(within(panel).getByRole("button", { name: "É insumo, não vacina" }));
    const supply = await screen.findByRole("dialog", { name: /UM/ });
    expect(await within(supply).findByLabelText("Insumo que chegou")).toBeVisible();
    await user.click(within(supply).getByRole("button", { name: "É vacina, não insumo" }));
    const back = await screen.findByRole("dialog", { name: /UM/ });
    await waitFor(() => expect(within(back).getByLabelText("Apresentação que chegou")).toHaveValue(supplyId(101)));
    expect(within(back).getByLabelText("Lote 2")).toHaveValue("UMA-2");
  });
  it("a nota digitada, sem arquivo, vai até a entrada", async () => {
    const { api, user } = mount();
    const create = vi.spyOn(api, "createReceipt");
    await user.click(await screen.findByRole("button", { name: "Digitar a nota" }));
    const note = noteXml(one);
    const key = /NFe(\d{44})/.exec(note)![1]!;
    fireEvent.change(await screen.findByLabelText("Chave de acesso"), { target: { value: key } });
    change("CNPJ do emitente", NOTE_SUPPLIER);
    change("Número", "7100");
    change("Emissão", "2026-12-01");
    change("Total", "30000");
    expect(screen.getByLabelText("Total")).toHaveValue("300,00");
    expect(await screen.findByText("Fornecedor Exemplo 1")).toBeVisible();
    await user.click(step(/Itens/));
    await user.click(screen.getByRole("button", { name: "Vacina" }));
    const panel = await screen.findByRole("dialog");
    await user.selectOptions(await within(panel).findByLabelText("Apresentação que chegou"), supplyId(101));
    await user.click(within(panel).getByRole("radio", { name: /^Embalagem/ }));
    fireEvent.change(within(panel).getByLabelText("Quantidade da nota"), { target: { value: "2" } });
    fireEvent.change(within(panel).getByLabelText("Lote 1"), { target: { value: "dig-1" } });
    fireEvent.change(within(panel).getByLabelText("Validade"), { target: { value: "31/12/2099" } });
    expect(within(panel).getByLabelText("Validade")).toHaveValue("31/12/2099");
    expect(within(panel).getByLabelText("Doses")).toHaveValue(20);
    await user.click(within(panel).getByText("Valores, despesas e tributos"));
    fireEvent.change(within(panel).getByLabelText(/Valor dos produtos|Produto/), { target: { value: "30000" } });
    await user.click(within(panel).getByRole("button", { name: "Voltar à lista" }));
    await review(user);
    await user.click(screen.getByRole("button", { name: "Confirmar entrada" }));
    await screen.findByText("Entrada confirmada");
    expect(create.mock.calls[0]![0]).toMatchObject({
      invoice: { accessKey: key, number: 7100, total: "300.00" },
      items: [
        { commercialUnit: "pack", quantity: 2, lots: [{ lotNumber: "DIG-1", expiresOn: "2099-12-31", doses: 20 }] },
      ],
    });
  });
  it("sem a tela nova na unidade, continua o formulário de antes", async () => {
    const session = admin();
    vi.spyOn(data, "createStockData").mockReturnValue(createStockMock(session));
    render(
      <SessionProvider session={session}>
        <WorkspaceProvider units={[unitId]}>
          <NewEntryPage />
        </WorkspaceProvider>
      </SessionProvider>,
    );
    expect(await screen.findByRole("button", { name: "Confirmar recebimento" })).toBeVisible();
  });
});
