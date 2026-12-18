import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { createSalesMock } from "@/mocks/commerce/sales";
import { getCommerceStore } from "@/mocks/commerce/store";
import { QuickSale } from "@/features/sales/quick-sale";
import { createDraft, saleContext } from "@/features/sales/quick-sale-data";
import { installBrowserMocks } from "../browser-mocks";
import { admin, reset, input, payer } from "./fixtures";

const { replace, params } = vi.hoisted(() => ({ replace: vi.fn(), params: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => params,
  usePathname: () => "/vendas/nova",
  useRouter: () => ({ replace, push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/patients/data", async () => ({
  createPatientsData: (await import("@/mocks/patients/data")).createPatientsMock,
}));
vi.mock("@/features/sales/quick-sale-data", () => ({ createDraft: vi.fn(), saleContext: vi.fn() }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  reset();
  window.history.replaceState({}, "", "/vendas/nova");
  params.delete("rascunho");
  vi.mocked(saleContext).mockResolvedValue({
    unitId: admin().activeUnitId,
    appointments: [],
    entitlements: [],
    drafts: [],
    truncated: false,
    vaccines: [],
  });
  vi.mocked(createDraft).mockImplementation((s, v) => createSalesMock(s).create(v));
});
function mount(id?: string, session = admin()) {
  return render(
    <SessionProvider session={session}>
      <QuickSale id={id} />
    </SessionProvider>,
  );
}
async function buildCart() {
  const name = await screen.findByRole("combobox", { name: "Paciente para novos itens" });
  fireEvent.change(name, { target: { value: "Ana Família" } });
  fireEvent.click(await screen.findByRole("option", { name: "Ana Família Exemplo" }));
  fireEvent.click(screen.getByRole("button", { name: "O pagador é o paciente" }));
  const lookup = screen.getByRole("combobox", { name: /Buscar vacina/ });
  fireEvent.change(lookup, { target: { value: "Taxa domiciliar" } });
  fireEvent.keyDown(lookup, { key: "Enter" });
  return screen.findByRole("article", { name: /Taxa domiciliar/ });
}
it("busca pessoa sem expor identificadores, salva ao parar de editar e reabre sem efeitos", async () => {
  const db = getCommerceStore(admin());
  const before = {
    sales: db.sales.length,
    titles: db.titles.length,
    entitlements: db.entitlements.length,
    movements: db.movements.length,
  };
  const view = mount();
  const row = await buildCart();
  expect(within(row).queryByText("Aplicar agora")).toBeNull();
  expect(within(row).queryByText(/RNDS|lote|validade/i)).toBeNull();
  expect(document.body.innerHTML).not.toContain(payer().cpf!);
  const qty = screen.getByLabelText("Quantidade do item 1");
  fireEvent.change(qty, { target: { value: "2" } });
  fireEvent.change(qty, { target: { value: "3" } });
  expect(createDraft).not.toHaveBeenCalled();
  await screen.findByText("Rascunho salvo", {}, { timeout: 3500 });
  expect(createDraft).toHaveBeenCalledTimes(1);
  const sale = db.sales.at(-1)!;
  expect({
    sales: db.sales.length,
    titles: db.titles.length,
    entitlements: db.entitlements.length,
    movements: db.movements.length,
  }).toEqual({ ...before, sales: before.sales + 1 });
  expect(sale).toMatchObject({
    status: "draft",
    paidTotal: "0.00",
    number: null,
    version: 1,
    items: [{ quantity: 3 }],
  });
  expect(window.location.search).toBe("?rascunho=" + sale.id);
  view.unmount();
  params.set("rascunho", sale.id);
  mount();
  expect(await screen.findByLabelText("Quantidade do item 1")).toHaveValue(3);
  expect(createDraft).toHaveBeenCalledTimes(1);
  expect(sale.version).toBe(1);
});
it("conferência explícita, gravação única e continuação no pagamento sem cobrar o cartão", async () => {
  const db = getCommerceStore(admin());
  mount();
  await buildCart();
  const submit = screen.getAllByRole("button", { name: "Confirmar venda" })[0]!;
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  fireEvent.click(submit);
  const dialog = within(await screen.findByRole("dialog"));
  const confirm = dialog.getByRole("button", { name: "Confirmar operação" });
  expect(confirm).toBeDisabled();
  fireEvent.click(dialog.getByLabelText("Conferi os dados e confirmo esta operação"));
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
  const sale = db.sales.at(-1)!;
  expect(sale).toMatchObject({ status: "confirmed", paidTotal: "0.00", payments: [] });
  expect(replace).toHaveBeenCalledWith("/vendas/" + sale.id + "?acao=receber");
  expect(createDraft).toHaveBeenCalledTimes(1);
});
it("se a criação ficar sem resposta, repete exatamente a chave e o corpo sem permitir nova venda", async () => {
  vi.mocked(createDraft).mockRejectedValueOnce(new Error("network"));
  mount();
  await buildCart();
  fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
  const button = await screen.findByRole("button", { name: "Recuperar gravação" });
  expect(screen.getByLabelText("Quantidade do item 1")).toBeDisabled();
  fireEvent.click(button);
  await screen.findByText("Rascunho salvo");
  const calls = vi.mocked(createDraft).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[0]).toEqual(calls[1]);
  expect(calls[1]![2]).toMatch(/^[a-f0-9-]{36}$/);
});
it("versão concorrente bloqueia a próxima gravação e preserva a versão de outra aba", async () => {
  const api = createSalesMock(admin());
  const sale = await api.create(input());
  mount(sale.id);
  const qty = await screen.findByLabelText("Quantidade do item 1");
  await api.update(sale.id, { ...input(), version: sale.version, notes: "Atualização concorrente" });
  fireEvent.change(qty, { target: { value: "5" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
  expect(await screen.findByRole("button", { name: "Reabrir a versão salva" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Salvar rascunho" })).toBeDisabled();
  expect(await api.get(sale.id)).toMatchObject({
    version: 2,
    notes: "Atualização concorrente",
    items: [{ quantity: 2 }],
  });
});
it("bloqueia a troca de unidade durante a gravação e pede confirmação ao descartar edição", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(false);
  mount();
  await buildCart();
  const changing = () => window.dispatchEvent(new Event("unit-will-change", { cancelable: true }));
  expect(changing()).toBe(false);
  expect(window.confirm).toHaveBeenCalledOnce();
  let reject!: (error: unknown) => void;
  vi.mocked(createDraft).mockImplementationOnce(
    () =>
      new Promise<C.Sale>((_, no) => {
        reject = no;
      }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
  expect(changing()).toBe(false);
  expect(window.confirm).toHaveBeenCalledOnce();
  reject(new ProblemError(problemFromCode("validation_failed")));
  await screen.findByText("Falha ao salvar");
});
it("consulta de outra unidade exibe o direito sem abrir os dados comerciais nem expor paciente na URL", async () => {
  vi.mocked(saleContext).mockImplementation(async (s, id) => ({
    unitId: s.activeUnitId,
    vaccines: [],
    drafts: [],
    appointments: [],
    truncated: false,
    entitlements: id
      ? [
          {
            id: "abcdef",
            saleId: null,
            saleNumber: null,
            saleItemId: "s",
            paid: null,
            vaccineId: "v",
            vaccineName: "Teste de outro CNPJ",
            status: "pending",
          },
        ]
      : [],
  }));
  mount();
  await buildCart();
  await screen.findByText("Direito de outra unidade");
  expect(screen.queryByText(/Venda null/)).toBeNull();
  expect(screen.getByRole("link", { name: "Agendar dose" })).toHaveAttribute(
    "href",
    "/agendamentos/novo?entitlementId=abcdef",
  );
});
it("nega busca de pacientes sem a permissão correspondente", async () => {
  const s = admin();
  mount(undefined, { ...s, permissions: s.permissions.filter((p) => p !== "patients.read") });
  await screen.findByText("Identificação");
  expect(screen.queryByRole("combobox", { name: "Pagador" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Paciente para novos itens" })).toBeNull();
  expect(createDraft).not.toHaveBeenCalled();
});

it("voltar à aba revalida a versão no servidor antes de editar um rascunho já salvo", async () => {
  const api = createSalesMock(admin());
  const sale = await api.create(input());
  mount(sale.id);
  const qty = await screen.findByLabelText("Quantidade do item 1");
  await api.update(sale.id, { ...input(), version: sale.version, notes: "Atualizado em outra aba" });
  fireEvent.focus(window);
  expect(await screen.findByRole("button", { name: "Reabrir a versão salva" })).toBeEnabled();
  expect(qty).toBeDisabled();
  expect(createDraft).not.toHaveBeenCalled();
});

it("voltar à aba sem rede não perde a conferência: ela acontece quando a rede volta", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const api = createSalesMock(admin());
  const sale = await api.create(input());
  mount(sale.id);
  await screen.findByLabelText("Quantidade do item 1");
  await api.update(sale.id, { ...input(), version: sale.version, notes: "Atualizado em outra aba" });
  online.mockReturnValue(false);
  fireEvent.offline(window);
  fireEvent.focus(window);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(screen.queryByRole("button", { name: "Reabrir a versão salva" })).toBeNull();
  online.mockReturnValue(true);
  fireEvent.online(window);
  expect(await screen.findByRole("button", { name: "Reabrir a versão salva" })).toBeEnabled();
});

async function stockFixture() {
  const unitId = admin().activeUnitId;
  const table = await createSalesMock(admin()).currentPrices({ unitId });
  const v = table.items.find((i) => i.itemKind === "vaccine")!;
  const stock: C.SaleContext["vaccines"][number] = {
    vaccineId: v.itemId,
    vaccineName: v.itemName,
    physical: 12,
    available: 0,
    pending: 12,
    blocked: 0,
    reserved: 0,
    expired: 0,
    quarantine: 0,
    recalled: 0,
    inTransit: 0,
    promised: 0,
    ownReserved: 0,
    products: [],
  };
  const result: C.SaleContext = {
    unitId,
    vaccines: [stock],
    drafts: [],
    entitlements: [],
    appointments: [],
    truncated: false,
  };
  vi.mocked(saleContext).mockResolvedValue(result);
  return { stock, result, v };
}
it("doze doses pendentes não liberam aplicação. O saldo é revalidado ao voltar do estoque", async () => {
  const { stock, result, v } = await stockFixture();
  mount();
  const search = await screen.findByRole("combobox", { name: /Buscar vacina/ });
  fireEvent.change(search, { target: { value: v.itemName } });
  fireEvent.click((await screen.findAllByRole("option", { name: /para aplicar agora/ }))[0]!);
  await screen.findByText(/12 pendente/);
  expect(screen.getByRole("link", { name: "Regularizar no estoque" })).toHaveAttribute(
    "href",
    "/estoque/cadastro-pendente",
  );
  const immediate = screen.getByRole("button", { name: "Aplicar agora" });
  expect(immediate).toBeDisabled();
  vi.mocked(saleContext).mockResolvedValue({ ...result, vaccines: [{ ...stock, available: 12, pending: 0 }] });
  fireEvent.focus(window);
  await waitFor(() => expect(immediate).toBeEnabled());
  fireEvent.click(immediate);
  expect(immediate).toHaveAttribute("aria-pressed", "true");
  expect(screen.getAllByRole("article")).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Quantidade do item 1"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Separar uma dose para agendar" }));
  expect(screen.getByLabelText("Quantidade do item 1")).toHaveValue(1);
  expect(screen.getByLabelText("Quantidade do item 2")).toHaveValue(1);
  expect(screen.getAllByRole("button", { name: "Agendar" })[1]).toHaveAttribute("aria-pressed", "true");
  expect(createDraft).not.toHaveBeenCalled();
});
it("preserva as duas identidades dos dependentes ao selecionar a responsável pelo vínculo", async () => {
  const { v } = await stockFixture();
  mount();
  const patient = await screen.findByRole("combobox", { name: "Paciente para novos itens" });
  fireEvent.change(patient, { target: { value: "Clara Família" } });
  fireEvent.click(await screen.findByRole("option", { name: "Clara Família Exemplo" }));
  fireEvent.click(await screen.findByRole("button", { name: "Ana Família Exemplo" }));
  const search = screen.getByRole("combobox", { name: /Buscar vacina/ });
  fireEvent.change(search, { target: { value: v.itemName } });
  fireEvent.keyDown(search, { key: "Enter" });
  fireEvent.click(await screen.findByRole("button", { name: "Davi Família Exemplo" }));
  fireEvent.change(search, { target: { value: v.itemName } });
  fireEvent.keyDown(search, { key: "Enter" });
  fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
  await screen.findByText("Rascunho salvo");
  expect(getCommerceStore(admin()).sales.at(-1)).toMatchObject({
    payer: { name: "Ana Família Exemplo" },
    items: [{ beneficiary: { name: "Clara Família Exemplo" } }, { beneficiary: { name: "Davi Família Exemplo" } }],
  });
});
it("usa preço fixo de contrato, deixa a cobrança para o Financeiro e trava o tipo ao salvar", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Empresa" }));
  const contract = screen.getByRole("combobox", { name: "Contrato ativo da unidade" });
  const active = await within(contract).findByRole("option", { name: /Nº 2/ });
  fireEvent.change(contract, { target: { value: active.getAttribute("value") } });
  const search = screen.getByRole("combobox", { name: /Buscar vacina/ });
  fireEvent.change(search, { target: { value: "Taxa domiciliar" } });
  fireEvent.click(await screen.findByRole("option", { name: /30,01/ }));
  fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
  await screen.findByText("Rascunho salvo");
  expect(contract).toBeDisabled();
  expect(getCommerceStore(admin()).sales.at(-1)).toMatchObject({
    payer: null,
    company: { contractNumber: 2 },
    billing: "invoice",
    total: "30.01",
    status: "draft",
    payments: [],
  });
});
