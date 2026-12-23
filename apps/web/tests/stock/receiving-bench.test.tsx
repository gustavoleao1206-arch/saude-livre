import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as C from "@sl/contracts";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import * as data from "@/features/stock/data";
import { NewEntryPage } from "@/features/stock/receiving/page";
import { forget } from "@/features/stock/receiving/unsaved";
import { WorkspaceProvider } from "@/features/stock/workspace/rollout";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { createStockMock } from "@/mocks/supplies/stock";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { installBrowserMocks } from "../browser-mocks";
import { noteXml, sevenItems, type Note } from "../support/receipt-note";
import { addProduct, ALFA_GTIN, alfa, beta, twoItems } from "../support/receiving-massa";
import { admin, unitId } from "./fixtures";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));
beforeAll(() => {
  installBrowserMocks();
  window.scrollTo = vi.fn() as typeof window.scrollTo;
});
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  localStorage.clear();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-12-21T15:00:00Z";
  window.history.replaceState(null, "", "/estoque/recebimentos/novo");
});
const problem = (code: C.ProblemCode, extra = {}) => new ProblemError(problemFromCode(code, extra));
type User = ReturnType<typeof userEvent.setup>;

function mount(profile: MockProfile = "admin", session = getMockSession(profile), api = createStockMock(session)) {
  vi.spyOn(data, "createStockData").mockReturnValue(api);
  const units = session.units.map((u) => u.id);
  const view = render(
    <SessionProvider session={session}>
      <WorkspaceProvider units={units} redesign={units} receiving={units}>
        <NewEntryPage />
      </WorkspaceProvider>
    </SessionProvider>,
  );
  return { api, session, user: userEvent.setup(), ...view };
}
async function upload(...notes: Note[]) {
  const files = notes.map((note) => {
    const content = noteXml(note);
    const f = new File([content], `${String(note.number)}.xml`, { type: "text/xml" });
    Object.defineProperty(f, "text", { value: async () => content });
    return f;
  });
  fireEvent.change(await screen.findByLabelText("Enviar a nota (XML, PDF ou foto)"), { target: { files } });
  return screen.findByRole("region", { name: "Itens da nota" });
}
const list = () => screen.getByRole("region", { name: "Itens da nota" });
const row = (name: RegExp) => within(list()).getByRole("button", { name });
const panel = (n = 1) => screen.getByRole("region", { name: `Item ${String(n)}` });
const part = (name: string, n = 1) => within(panel(n)).getByRole("region", { name });
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const step = (name: RegExp) =>
  within(screen.getByRole("navigation", { name: "Etapas do recebimento" })).getByRole("button", { name });
const matched = () => waitFor(() => expect(screen.queryByText("Procurando no catálogo…")).toBeNull());
const available = async (api: data.StockData) =>
  (await api.center({ unitId, periodDays: "90" })).kpis.quantity.available;
const scan = async (user: User, box: HTMLElement, code: string) => {
  change(within(box).getByLabelText("Código do frasco ou da caixa"), code);
  await user.click(within(box).getByRole("button", { name: "Ler código" }));
};
async function finish(user: User) {
  await screen.findByRole("region", { name: "Resumo da entrada" });
  change(screen.getByLabelText("Temperatura (°C)"), "5");
  const why = screen.queryByLabelText(/^Justificativa/);
  if (why) change(why, "Conferência sintética sem pedido");
  await user.click(screen.getByLabelText(/Conferi os dados e confirmo a entrada em/));
  await user.click(screen.getByRole("button", { name: "Confirmar entrada" }));
}

describe("01 · a nota de dois itens sem apresentação ativa", () => {
  it("mostra o que a nota traz nos dois itens, explica o que falta e não atribui marca", async () => {
    const { user } = mount();
    await upload(twoItems);
    await matched();
    expect(screen.getByText("0 de 2 itens conferidos · 2 para identificar")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Recebimento de vacinas" })).toBeVisible();
    expect(within(list()).getAllByText("Falta identificar a embalagem no catálogo.")).toHaveLength(2);
    expect(within(list()).getByText("20 embalagens")).toBeVisible();
    expect(within(list()).getByText("Lote LA1 · Validade 31/03/2031")).toBeVisible();
    // Os campos de edição trazem o que a lista mostra, nos dois itens, indo e voltando.
    for (const [name, n, quantity, lot, expiry] of [
      [/MARCALFA/, 1, 20, "LA1", "31/03/2031"],
      [/MARCABETA/, 2, 21, "LB1", "30/09/2029"],
      [/MARCALFA/, 1, 20, "LA1", "31/03/2031"],
    ] as const) {
      await user.click(row(name));
      const box = panel(n);
      expect(within(box).getByLabelText("Quantidade")).toHaveValue(quantity);
      expect(within(box).getByRole("radio", { name: /^Embalagem/ })).toBeChecked();
      expect(within(box).getByLabelText("Lote")).toHaveValue(lot);
      expect(within(box).getByLabelText("Validade")).toHaveValue(expiry);
      expect(within(box).getByLabelText("Doses")).toHaveValue(null);
    }
    expect(
      within(panel(1)).getByText(
        `O código de barras da nota (${ALFA_GTIN}) não está em nenhuma apresentação ativa do catálogo.`,
      ),
    ).toBeVisible();
    await user.click(row(/MARCABETA/));
    expect(within(panel(2)).getByText("A nota não traz o código de barras.")).toBeVisible();
  });
});

describe("02 e 03 · identificar", () => {
  it("um GTIN único identifica sozinho, em qualquer posição do catálogo, e ainda pede a conferência", async () => {
    const { user } = mount();
    for (let n = 0; n < 60; n++) addProduct(admin(), 5000 + n, { tradeName: `Aaa enchimento ${String(n)}` });
    const product = addProduct(admin(), 5999, { tradeName: "Zeta Marcalfa", gtin: ALFA_GTIN });
    await upload(twoItems);
    await screen.findByText("0 de 2 itens conferidos · 1 para identificar");
    expect(within(row(/Zeta Marcalfa/)).getByText("Identificado. Falta conferir.")).toBeVisible();
    await user.click(row(/Zeta Marcalfa/));
    expect(within(panel()).getByText("Identificada pelo código de barras")).toBeVisible();
    expect(within(panel()).getByText("20 embalagens × 1 dose por embalagem = 20 doses")).toBeVisible();
    expect(within(panel()).getByLabelText("Doses")).toHaveValue(20);
    await user.click(within(panel()).getByRole("button", { name: "Conferir e avançar" }));
    expect(screen.getByText("1 de 2 itens conferidos · 1 para identificar")).toBeVisible();
    // Abre o próximo pendente, com o foco no título.
    await waitFor(() => expect(within(panel(2)).getByRole("heading", { level: 2 })).toHaveFocus());
    expect(product.id).toBe(supplyId(5999));
  });
  it("busca no catálogo inteiro sem sair do painel e só escolhe quando a pessoa toca", async () => {
    const { user } = mount();
    for (let n = 0; n < 60; n++) addProduct(admin(), 5000 + n, { tradeName: `Aaa enchimento ${String(n)}` });
    addProduct(admin(), 5998, { tradeName: "Marcabeta 20", manufacturer: "Laboratório Zê" });
    await upload(twoItems);
    await matched();
    await user.click(within(list()).getByRole("button", { name: "Buscar no catálogo: item 2" }));
    const search = await screen.findByRole("region", { name: "Busca no catálogo" });
    const input = within(search).getByLabelText(/Nome, vacina, fabricante/);
    expect(input).toHaveFocus();
    change(input, "marcabeta ze");
    expect(within(search).getByText("1 apresentação ativa")).toBeVisible();
    expect(within(search).getByText("1 dose por frasco ou seringa, 1 por embalagem")).toBeVisible();
    await user.click(within(search).getByRole("button", { name: "Usar esta: Marcabeta 20" }));
    expect(screen.queryByRole("region", { name: "Busca no catálogo" })).toBeNull();
    expect(within(panel(2)).getByText("Escolhida na conferência")).toBeVisible();
    expect(within(panel(2)).getByLabelText("Doses")).toHaveValue(21);
    expect(within(panel(2)).getByLabelText(/Guardar para as próximas notas: o código 900002/)).toBeChecked();
  });
  it("cadastra no painel, sem janela, mantém o que foi digitado e já usa na linha certa", async () => {
    const { user } = mount();
    await upload(twoItems);
    await matched();
    await user.click(row(/MARCABETA/));
    change(within(panel(2)).getByLabelText("Lote"), "lb9");
    await user.click(within(panel(2)).getByRole("button", { name: "Cadastrar apresentação" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    const form = await screen.findByRole("region", { name: "Cadastrar apresentação" });
    expect(await within(form).findByLabelText(/Doses por frasco/)).toHaveValue(null);
    expect(within(form).getByLabelText(/Frascos por embalagem/)).toHaveValue(null);
    expect(within(form).getByLabelText(/Volume/)).toHaveValue(0.5);
    await user.selectOptions(within(form).getByLabelText(/^Vacina/), supplyId(1));
    change(within(form).getByLabelText(/^Fabricante(?! na)/), "Laboratório X");
    change(within(form).getByLabelText(/Nome comercial/), "Marcabeta 20");
    change(within(form).getByLabelText(/Doses por frasco/), "1");
    change(within(form).getByLabelText(/Frascos por embalagem/), "1");
    change(within(form).getByLabelText(/Registro/), "1234567890555");
    await user.click(within(form).getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Cadastrar apresentação" })).toBeNull());
    expect(within(panel(2)).getByText("Cadastrada nesta conferência")).toBeVisible();
    expect(within(panel(2)).getByLabelText("Lote")).toHaveValue("LB9");
    expect(within(panel(2)).getByLabelText("Doses")).toHaveValue(21);
    expect(within(row(/MARCALFA/)).getByText("Falta identificar a embalagem no catálogo.")).toBeVisible();
  });
  it("mostra o que já existe antes de repetir um cadastro", async () => {
    const { user } = mount();
    addProduct(admin(), 5001, { tradeName: "Marcabeta 20 adulto" });
    await upload(twoItems);
    await matched();
    await user.click(within(list()).getByRole("button", { name: "Cadastrar apresentação: item 2" }));
    const form = await screen.findByRole("region", { name: "Cadastrar apresentação" });
    await user.selectOptions(await within(form).findByLabelText(/^Vacina/), supplyId(1));
    change(within(form).getByLabelText(/Nome comercial/), "Marcabeta 20");
    expect(await within(form).findByText("Pode já existir no catálogo")).toBeVisible();
    await user.click(within(form).getByRole("button", { name: "Usar esta: Marcabeta 20 adulto" }));
    expect(within(panel(2)).getByRole("heading", { name: /Marcabeta 20 adulto/ })).toBeVisible();
  });
  it("quem não cadastra deixa para depois, e a pendência fica guardada", async () => {
    const { api, user } = mount("aplicador");
    await upload(twoItems);
    await matched();
    await user.click(row(/MARCALFA/));
    expect(within(panel()).queryByRole("button", { name: "Cadastrar apresentação" })).toBeNull();
    expect(within(panel()).getByText(/quem cuida do catálogo pode cadastrar a apresentação/)).toBeVisible();
    await user.click(within(panel()).getByRole("button", { name: "Deixar para depois" }));
    expect(panel(2)).toBeVisible();
    await user.click(within(panel(2)).getByRole("button", { name: "Salvar e sair" }));
    expect(await screen.findByRole("button", { name: "Retomar conferência" })).toBeVisible();
    expect((await api.receiptDrafts({ unitId })).items[0]).toMatchObject({ pendingCount: 2 });
  });
});

describe("04 · códigos que não fecham", () => {
  it("diz que o código é inválido, cita a desativada e não escolhe por texto", async () => {
    const { user } = mount();
    addProduct(admin(), 5001, { tradeName: "Marcalfa", gtin: ALFA_GTIN, status: "inactive" });
    addProduct(admin(), 5002, { tradeName: "Marcabeta 20" });
    await upload({ number: 7301, items: [alfa, { ...beta, gtin: "7890000000995" }] });
    await matched();
    await user.click(row(/MARCALFA/));
    expect(within(panel()).getByText(/Marcalfa · Laboratório X tem o mesmo código, mas está desativada/)).toBeVisible();
    await user.click(row(/MARCABETA/));
    expect(within(panel(2)).getByText(/7890000000995\) é inválido e não foi usado/)).toBeVisible();
    // Só sugere, com o motivo.
    expect(within(panel(2)).getByText("Pode ser uma destas. Confira na caixa:")).toBeVisible();
    expect(within(panel(2)).getByText(/^Por que aparece: /)).toBeVisible();
    expect(screen.getByText(/2 para identificar/)).toBeVisible();
  });
  it("a caixa de outra vacina para tudo e mostra os dois lados até alguém decidir", async () => {
    const { user } = mount();
    addProduct(admin(), 5001, { tradeName: "Marcalfa", gtin: ALFA_GTIN });
    addProduct(admin(), 5002, { tradeName: "Outra Marca", gtin: "7890000000017" });
    await upload(twoItems);
    await screen.findByText("0 de 2 itens conferidos · 1 para identificar");
    await user.click(row(/Marcalfa/));
    await user.click(within(panel()).getByRole("button", { name: "Ler a caixa" }));
    await scan(user, part("Identificar vacina recebida"), "7890000000017");
    const conflict = within(panel()).getByRole("group", { name: "A caixa lida difere da nota" });
    await waitFor(() => expect(conflict).toHaveFocus());
    expect(within(conflict).getByText("Marcalfa · Laboratório X")).toBeVisible();
    expect(within(conflict).getByText("Outra Marca · Laboratório X")).toBeVisible();
    // Não associa, não avança.
    expect(within(panel()).getByRole("heading", { level: 2 })).toHaveTextContent("Marcalfa");
    await user.click(within(panel()).getByRole("button", { name: "Conferir e avançar" }));
    expect(within(panel()).getByText(/^Antes de avançar: A caixa lida difere/)).toBeVisible();
    expect(screen.getByText(/^0 de 2 itens conferidos/)).toBeVisible();
    await user.click(within(conflict).getByRole("button", { name: "Vale o que está na caixa" }));
    expect(within(panel()).getByRole("heading", { level: 2 })).toHaveTextContent("Outra Marca");
    expect(within(panel()).getByText("Identificada pela caixa lida")).toBeVisible();
  });
  it("sem código na nota, a caixa lida identifica quando é uma só", async () => {
    const { user } = mount();
    addProduct(admin(), 5002, { tradeName: "Marcabeta 20", gtin: "7890000000017" });
    await upload(twoItems);
    await matched();
    await user.click(row(/MARCABETA/));
    await user.click(within(panel(2)).getByRole("button", { name: "Ler a caixa" }));
    await scan(user, part("Identificar vacina recebida", 2), "7890000000017");
    expect(within(panel(2)).getByText("Marcabeta 20 identificada pela caixa.")).toBeVisible();
    expect(within(panel(2)).getByLabelText("Doses")).toHaveValue(21);
  });
});

describe("05 e 06 · doses, lotes e recusa", () => {
  it("mudou o que foi conferido, o item pede nova conferência", async () => {
    const { user } = mount();
    addProduct(admin(), 5001, { tradeName: "Marcalfa", gtin: ALFA_GTIN });
    await upload({ number: 7302, items: [alfa] });
    await screen.findByText("0 de 1 item conferido");
    await user.click(within(panel()).getByRole("button", { name: "Conferir e revisar" }));
    expect(await screen.findByRole("region", { name: "Resumo da entrada" })).toBeVisible();
    await user.click(step(/Itens/));
    expect(screen.getByText("1 de 1 item conferido")).toBeVisible();
    change(within(panel()).getByLabelText("Quantidade"), "19");
    expect(screen.getByText("0 de 1 item conferido")).toBeVisible();
    // As doses que ninguém digitou acompanham, e o valor da nota fica à vista.
    expect(within(panel()).getByText("Ajustado na conferência")).toBeVisible();
    await user.click(within(panel()).getByRole("button", { name: "Usar o da nota: Quantidade" }));
    expect(within(panel()).getByLabelText("Quantidade")).toHaveValue(20);
    expect(screen.getByText("1 de 1 item conferido")).toBeVisible();
  });
  it("12 livres, 6 retidas e 2 recusadas: a conta fecha e o estoque recebe 18", async () => {
    const { api, user } = mount();
    addProduct(admin(), 5001, { tradeName: "Marcalfa", gtin: ALFA_GTIN });
    const before = await available(api);
    const create = vi.spyOn(api, "createReceipt");
    await upload({ number: 7303, items: [alfa] });
    await screen.findByText("0 de 1 item conferido");
    await user.click(within(panel()).getByLabelText("Alguma dose deste item foi recusada na porta"));
    change(within(panel()).getByLabelText("Doses recusadas"), "2");
    // Com um lote só, o recusado sai dele.
    expect(within(panel()).getByLabelText("Doses")).toHaveValue(18);
    await user.selectOptions(within(panel()).getByLabelText("Motivo da recusa"), "damaged");
    change(within(panel()).getByLabelText("Doses"), "12");
    expect(within(panel()).getByText("Faltam 6 doses nos lotes ou na recusa.")).toBeVisible();
    await user.click(within(panel()).getByRole("button", { name: "Outro lote" }));
    change(within(panel()).getByLabelText("Lote 2"), "la2");
    change(within(panel()).getAllByLabelText("Validade")[1]!, "03/2030");
    expect(within(panel()).getByText("Vale até 31/03/2030")).toBeVisible();
    change(within(panel()).getAllByLabelText("Doses")[1]!, "6");
    await user.click(within(panel()).getAllByLabelText(/Reter este lote/)[1]!);
    change(within(panel()).getByLabelText("Motivo da retenção"), "Embalagem amassada, a conferir");
    expect(within(panel()).getByText("Entram 18 doses: 12 disponíveis e 6 retidas.")).toBeVisible();
    // Custo: a parte das recusadas não vira custo do estoque.
    expect(within(panel()).getByText(/Entram 18 doses das 20 doses/)).toBeInTheDocument();
    await user.click(within(panel()).getByRole("button", { name: "Conferir e revisar" }));
    await finish(user);
    expect(await screen.findByText("Entrada confirmada")).toHaveFocus();
    expect(create.mock.calls[0]![0].items[0]).toMatchObject({
      quantity: 20,
      refusal: { doses: 2, reason: "damaged", note: null },
      lots: [
        { lotNumber: "LA1", doses: 12, holdReason: null },
        { lotNumber: "LA2", doses: 6, holdReason: "Embalagem amassada, a conferir" },
      ],
    });
    expect(create.mock.calls[0]![0].draft).toMatchObject({ version: expect.any(Number) as number });
    expect(await available(api)).toBe(before + 12);
    const proof = screen.getByRole("region", { name: "Comprovante da entrada" });
    expect(within(proof).getAllByRole("link", { name: /Ver o lote/ })).toHaveLength(2);
    expect(within(proof).getByRole("link", { name: "Ver recebimento" })).toBeVisible();
    expect(within(proof).getByRole("link", { name: "Ver movimentações" })).toBeVisible();
  });
  it("a recusa total não pede lote nem justificativa de pedido", async () => {
    const { user } = mount();
    addProduct(admin(), 5001, { tradeName: "Marcalfa", gtin: ALFA_GTIN });
    await upload({ number: 7304, items: [alfa] });
    await screen.findByText("0 de 1 item conferido");
    await user.click(within(panel()).getByLabelText("Alguma dose deste item foi recusada na porta"));
    await user.click(within(panel()).getByRole("button", { name: "Recusar as 20 doses" }));
    await user.selectOptions(within(panel()).getByLabelText("Motivo da recusa"), "damaged");
    expect(within(panel()).queryByLabelText("Lote")).toBeNull();
    expect(within(panel()).getByText(/não há custo por dose/)).toBeVisible();
    await user.click(within(panel()).getByRole("button", { name: "Conferir e revisar" }));
    await screen.findByRole("region", { name: "Resumo da entrada" });
    expect(screen.queryByLabelText(/^Justificativa/)).toBeNull();
  });
});

describe("08 a 10 · guardar, retomar e unidades", () => {
  it("retoma no item, com zero e campo limpo de propósito como ficaram", async () => {
    const { user, api } = mount();
    addProduct(admin(), 5001, { tradeName: "Marcalfa", gtin: ALFA_GTIN });
    await upload(twoItems);
    await screen.findByText("0 de 2 itens conferidos · 1 para identificar");
    await user.click(row(/Marcalfa/));
    change(within(panel()).getByLabelText("Validade"), "");
    change(within(panel()).getByLabelText("Doses"), "7");
    // Trocou a vacina de propósito: a busca da retomada não desfaz.
    await user.click(within(panel()).getByRole("button", { name: "Alterar vínculo" }));
    await user.click(screen.getByRole("button", { name: "Deixar sem vínculo" }));
    expect(await screen.findByText(/^Salvo às \d{2}:\d{2}$/)).toBeVisible();
    const before = await available(api);
    await user.click(within(panel()).getByRole("button", { name: "Salvar e sair" }));
    await user.click(await screen.findByRole("button", { name: "Retomar conferência" }));
    await matched();
    await user.click(row(/MARCALFA/));
    expect(within(panel()).getByLabelText("Validade")).toHaveValue("");
    expect(within(panel()).getByLabelText("Doses")).toHaveValue(7);
    expect(screen.getByText(/2 para identificar/)).toBeVisible();
    expect(await available(api)).toBe(before);
  });
  it("a falha ao salvar aparece e se repete num toque", async () => {
    const { api, user } = mount();
    await upload(twoItems);
    await matched();
    await screen.findByText(/^Salvo/);
    const real = api.updateReceiptDraft.bind(api);
    const update = vi.spyOn(api, "updateReceiptDraft").mockRejectedValueOnce(new TypeError("Failed to fetch"));
    change(within(panel()).getByLabelText("Lote"), "LA9");
    expect(await screen.findByText(/Falha ao salvar/)).toBeVisible();
    update.mockImplementation(real);
    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText(/^Salvo às/)).toBeVisible();
  });
  it("alterada em outra tela: avisa e não deixa confirmar a versão velha", async () => {
    const { api, user, unmount } = mount();
    addProduct(admin(), 5001, { tradeName: "Marcalfa", gtin: ALFA_GTIN });
    await upload({ number: 7305, items: [alfa] });
    await screen.findByText("0 de 1 item conferido");
    await screen.findByText(/^Salvo/);
    vi.spyOn(api, "updateReceiptDraft").mockRejectedValue(problem("resource.version_conflict"));
    await user.click(within(panel()).getByRole("button", { name: "Conferir e revisar" }));
    expect(await screen.findByRole("button", { name: "Abrir a versão mais nova" })).toBeVisible();
    expect(screen.getByRole("button", { name: /Esta conferência foi alterada em outra tela/ })).toBeVisible();
    expect(screen.getByRole("button", { name: "Confirmar entrada" })).toBeDisabled();
    // O que não deu para guardar fica na memória da aba: não pode passar para o próximo teste, que repete os ids.
    const [left] = (await api.receiptDrafts({ unitId })).items;
    unmount();
    await waitFor(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });
    forget(left!.id);
  });
  it("a nota de outro CNPJ avisa de qual unidade é e não troca nada sozinha", async () => {
    const session = getMockSession("admin");
    session.units[1]!.legalEntityCnpj = "11222333000262";
    mount("admin", session);
    await upload({ ...twoItems, recipient: "11222333000262" });
    expect(await screen.findByText(/A nota é do CNPJ 11\.222\.333\/0002-62, de /)).toBeVisible();
    expect(screen.getByText(session.units.find((u) => u.id === unitId)!.name)).toBeVisible();
  });
});

describe("11 e 12 · a lista, os filtros e os insumos", () => {
  it("filtra, busca por lote e código, e mantém o filtro ao trocar de item", async () => {
    const { user } = mount();
    addProduct(admin(), 5001, { tradeName: "Marcalfa", gtin: ALFA_GTIN });
    await upload(twoItems);
    await screen.findByText("0 de 2 itens conferidos · 1 para identificar");
    await user.click(screen.getByRole("button", { name: "Para identificar 1" }));
    expect(within(list()).queryByRole("button", { name: /Marcalfa/ })).toBeNull();
    await user.click(row(/MARCABETA/));
    expect(screen.getByRole("button", { name: "Para identificar 1" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Todos 2" }));
    const search = screen.getByLabelText(/Buscar por produto/);
    change(search, "la1");
    expect(within(list()).queryByRole("button", { name: /MARCABETA/ })).toBeNull();
    change(search, "900002");
    expect(row(/MARCABETA/)).toBeVisible();
    change(search, ALFA_GTIN);
    fireEvent.keyDown(search, { key: "Enter" });
    expect(within(panel(1)).getByRole("heading", { level: 2 })).toHaveTextContent("Marcalfa");
  });
  it("a nota de sete itens, com insumo e multidose, entra igual à tela anterior", async () => {
    const { api, user } = mount();
    const before = await available(api);
    const create = vi.spyOn(api, "createReceipt");
    await upload({ number: 7001, items: sevenItems });
    await matched();
    for (let guard = 0; guard < 12 && !screen.queryByRole("region", { name: "Resumo da entrada" }); guard++) {
      const box = screen.getByRole("region", { name: /^Item \d$/ });
      const name = within(box).getByRole("heading", { level: 2 }).textContent;
      if (within(box).queryByText(/A nota usa/))
        await user.click(within(box).getByRole("radio", { name: /3/.test(name) ? /^Dose/ : /^Frasco/ }));
      await user.click(within(box).getByRole("button", { name: /^(Conferir e|Revisar|Próxima)/ }));
    }
    await finish(user);
    await screen.findByText("Entrada confirmada");
    expect(create).toHaveBeenCalledOnce();
    expect(await available(api)).toBe(before + 79);
    expect(getSuppliesStore(admin()).products.length).toBe(6);
  });
  it("a resposta se perde antes do último salvamento: repetir usa a mesma chave e traz o comprovante", async () => {
    const { api, user } = mount();
    addProduct(admin(), 5001, { tradeName: "Marcalfa", gtin: ALFA_GTIN });
    const before = await available(api);
    const real = api.createReceipt.bind(api);
    const create = vi.spyOn(api, "createReceipt").mockImplementationOnce(async (input, key) => {
      await real(input, key);
      throw new TypeError("Failed to fetch");
    });
    const update = vi.spyOn(api, "updateReceiptDraft");
    await upload({ number: 7307, items: [alfa] });
    await screen.findByText("0 de 1 item conferido");
    await user.click(within(panel()).getByRole("button", { name: "Conferir e revisar" }));
    await finish(user);
    expect(await screen.findByText(/a entrada pode ter sido registrada/)).toBeVisible();
    // A conferência já não existe na API: o salvamento seguinte é recusado, e isso não pode trancar a repetição.
    await waitFor(() => expect(update).toHaveBeenCalled());
    await waitFor(async () => {
      const results = await Promise.allSettled(update.mock.results.map((r) => r.value as Promise<unknown>));
      expect(results.some((r) => r.status === "rejected")).toBe(true);
    });
    expect(screen.queryByText(/já foi lançada ou descartada/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Confirmar entrada" }));
    await screen.findByText("Entrada confirmada");
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
    expect(await available(api)).toBe(before + 20);
  });
  it("dois toques em Confirmar fazem uma entrada só", async () => {
    const { api, user } = mount();
    addProduct(admin(), 5001, { tradeName: "Marcalfa", gtin: ALFA_GTIN });
    const create = vi.spyOn(api, "createReceipt");
    await upload({ number: 7306, items: [alfa] });
    await screen.findByText("0 de 1 item conferido");
    await user.click(within(panel()).getByRole("button", { name: "Conferir e revisar" }));
    await screen.findByRole("region", { name: "Resumo da entrada" });
    change(screen.getByLabelText("Temperatura (°C)"), "5");
    change(screen.getByLabelText(/^Justificativa/), "Conferência sintética sem pedido");
    await user.click(screen.getByLabelText(/Conferi os dados/));
    const button = screen.getByRole("button", { name: "Confirmar entrada" });
    fireEvent.click(button);
    fireEvent.click(button);
    await screen.findByText("Entrada confirmada");
    expect(create).toHaveBeenCalledOnce();
  });
});
