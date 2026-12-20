import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { createSalesMock } from "@/mocks/commerce/sales";
import { createCashMock } from "@/mocks/commerce/cash";
import { getCommerceStore, commerceMockControls } from "@/mocks/commerce/store";
import { SaleDetailPage } from "@/features/sales/detail";
import { SaleFormPage } from "@/features/sales/form";
import { ApprovalsPage, STALE_REQUEST_MESSAGE } from "@/features/sales/approvals";
import { CancellationForm, RerouteForm } from "@/features/sales/requests";
import { PaymentForm } from "@/features/sales/payment";
import { PricesPage } from "@/features/sales/prices";
import { unitDateTime } from "@/features/sales/validity-field";
import * as patientData from "@/features/patients/data";
import { createPatientsMock } from "@/mocks/patients/data";
import { installBrowserMocks } from "../browser-mocks";
import { admin, reception, manager, reset, input, payer, confirmed, invariants, cid } from "./fixtures";
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/vendas",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/patients/data", async () => ({
  createPatientsData: (await import("@/mocks/patients/data")).createPatientsMock,
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
});
afterEach(invariants);
function mount(node: ReactNode, session = reception()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
async function confirm(label: string, scope: HTMLElement = document.body) {
  const view = within(scope);
  const check = view.getByLabelText("Conferi os dados e confirmo esta operação");
  if (!(check as HTMLInputElement).checked) await userEvent.click(check);
  await userEvent.click(view.getByRole("button", { name: label }));
}
async function refundSale(method: "cash" | "pix" | "credit_card") {
  const api = createSalesMock(reception());
  const draft = await confirmed();
  const payment: C.SalePaymentCreateRequest =
    method === "cash"
      ? { method, amount: "100", tendered: "100" }
      : method === "pix"
        ? { method, amount: "100", pixE2eId: `E${"6".repeat(31)}` }
        : {
            method,
            amount: "100",
            acquirerId: cid(450),
            cardBrand: "visa",
            nsu: "SCREEN01",
            cardMode: "installment_merchant",
            installments: 3,
          };
  const sale = await api.pay(draft.id, payment);
  return { api, sale };
}
async function requestRefund(sale: C.Sale) {
  mount(<CancellationForm sale={sale} onSave={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(/Doses a cancelar/), { target: { value: "1" } });
  const amount = screen.getByLabelText(`Devolver do recibo ${sale.payments[0]!.receiptNumber}`);
  expect(amount).toBeEnabled();
  fireEvent.change(amount, { target: { value: "50,00" } });
  fireEvent.change(screen.getByLabelText("Motivo do cancelamento"), { target: { value: "Cancelar uma unidade" } });
  if (sale.payments[0]!.method === "pix") {
    const key = screen.getByLabelText("Chave PIX do pagador");
    expect(key).toHaveAttribute("autocomplete", "off");
    fireEvent.change(key, { target: { value: "sintetico@example.test" } });
  }
  await confirm("Enviar pedido de cancelamento");
  await screen.findByText("Alterações salvas com sucesso.");
  cleanup();
  const api = createSalesMock(reception());
  const req = (await api.get(sale.id)).requests[0]!;
  await createSalesMock(manager()).approveRequest(req.id, { saleVersion: req.saleVersion });
  return (await api.get(sale.id)).refunds[0]!;
}
it("tela planeja e executa estorno no cartão não confirmado", async () => {
  const { api, sale } = await refundSale("credit_card");
  await requestRefund(sale);
  mount(<SaleDetailPage id={sale.id} />);
  await userEvent.click(await screen.findByRole("button", { name: /^Executar devolução do recibo/ }));
  const d = screen.getByRole("dialog");
  fireEvent.change(within(d).getByLabelText("NSU do estorno"), { target: { value: "REVSCREEN01" } });
  await confirm("Confirmar devolução", d);
  await screen.findByText("Estorno no cartão registrado. Recebíveis e débito do adquirente atualizados.");
  expect((await api.get(sale.id)).refunds[0]).toMatchObject({ status: "done", reversalNsu: "REVSCREEN01" });
  expect(screen.queryByRole("button", { name: /^Comprovante da devolução/ })).not.toBeInTheDocument();
});
it("tela permite plano PIX e execução espera confirmação do Financeiro", async () => {
  const { api, sale } = await refundSale("pix");
  const refund = await requestRefund(sale);
  mount(<SaleDetailPage id={sale.id} />);
  await userEvent.click(await screen.findByRole("button", { name: /^Executar devolução do recibo/ }));
  const d = screen.getByRole("dialog");
  expect(within(d).queryByLabelText("NSU do estorno")).not.toBeInTheDocument();
  await confirm("Confirmar devolução", d);
  await screen.findByText(C.problemCodeInfo("sale.payment_unconfirmed").message);
  expect((await api.get(sale.id)).refunds[0]!.status).toBe("pending");
  const title = getCommerceStore(admin()).titles.find((t) => t.paymentId === sale.payments[0]!.id)!;
  title.status = "settled";
  title.remaining = "0.00";
  await userEvent.click(within(d).getByRole("button", { name: "Confirmar devolução" }));
  await screen.findByText("Devolução encaminhada ao Financeiro como conta a pagar ao pagador.");
  expect(getCommerceStore(admin()).titles.find((t) => t.refundId === refund.id)).toMatchObject({
    direction: "payable",
    origin: "refund",
    counterparty: { kind: "person", id: sale.payer!.personId },
  });
});
it("pagamento do saldo deixa pedido desatualizado e tela só oferece rejeitar", async () => {
  const api = createSalesMock(reception());
  const sale = await confirmed();
  const req = await api.createRequest(sale.id, {
    kind: "cancellation",
    version: sale.version,
    items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
    refundPlan: [],
    reason: "Pedido anterior ao pagamento",
  });
  await api.pay(sale.id, { method: "cash", amount: "100", tendered: "100" });
  mount(<ApprovalsPage />, manager());
  const article = (await screen.findByText("Motivo: Pedido anterior ao pagamento")).closest("article")!;
  await userEvent.click(within(article).getByRole("button", { name: "Aprovar pedido" }));
  await confirm("Confirmar decisão", screen.getByRole("dialog"));
  await screen.findAllByText(STALE_REQUEST_MESSAGE);
  const updated = screen.getByText("Motivo: Pedido anterior ao pagamento").closest("article")!;
  expect(within(updated).queryByRole("button", { name: "Aprovar pedido" })).not.toBeInTheDocument();
  await userEvent.click(within(updated).getByRole("button", { name: "Rejeitar pedido" }));
  fireEvent.change(screen.getByLabelText("Motivo da rejeição"), { target: { value: "Venda mudou com pagamento" } });
  await confirm("Confirmar decisão", screen.getByRole("dialog"));
  await screen.findByText("Decisão registrada com sucesso.");
  expect((await api.get(sale.id)).requests.find((r) => r.id === req.id)?.status).toBe("rejected");
});
it.each(["item", "sale"] as const)("erro de desconto %s associa e foca campo na tela real", async (kind) => {
  const api = createSalesMock(reception());
  const draft = await api.create(input());
  mount(<SaleFormPage id={draft.id} />);
  const label = kind === "item" ? "Desconto do item" : "Desconto na venda";
  const value = await screen.findByLabelText(label, { exact: true });
  await userEvent.selectOptions(screen.getByLabelText(`${label}: tipo`, { exact: true }), "amount");
  fireEvent.change(value, { target: { value: "101,00" } });
  await userEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
  await waitFor(() => expect(value).toHaveAttribute("aria-invalid", "true"));
  expect(document.getElementById(value.getAttribute("aria-describedby")!.split(" ").at(-1)!)).toHaveTextContent(
    "O desconto não pode ultrapassar o valor dos itens.",
  );
  expect(value).toHaveFocus();
});
it("tela fecha à força sessão aberta e oculta ação na submetida", async () => {
  const adminCash = createCashMock(admin());
  const opened = await adminCash.open({ unitId: admin().activeUnitId!, registerId: cid(102), countedAmount: "0" });
  const submitted = await adminCash.submit(opened.id, { version: opened.version, countedAmount: "10" });
  commerceMockControls.now = "2026-11-15T04:00:00Z";
  mount(<ApprovalsPage />, manager());
  await userEvent.click(await screen.findByRole("button", { name: /^Conferir sessão de Davi Exemplo em/ }));
  const d = screen.getByRole("dialog");
  await userEvent.click(await within(d).findByRole("button", { name: "Fechar à força" }));
  fireEvent.change(within(d).getByLabelText("Dinheiro recontado"), { target: { value: "300,00" } });
  fireEvent.change(within(d).getByLabelText("Justificativa da conferência"), {
    target: { value: "Operador saiu sem fechar" },
  });
  await confirm("Confirmar decisão do caixa", d);
  await screen.findByText(/Caixa fechado à força. Esperado:/);
  expect(getCommerceStore(admin()).sessions.find((s) => s.id === cid(600))).toMatchObject({
    status: "closed",
    closeKind: "forced",
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(submitted.status).toBe("submitted");
  await userEvent.click(screen.getByRole("button", { name: new RegExp(`Conferir sessão de ${admin().user.name} em`) }));
  await within(screen.getByRole("dialog")).findByRole("button", { name: "Conferir fechamento" });
  expect(within(screen.getByRole("dialog")).queryByRole("button", { name: "Fechar à força" })).not.toBeInTheDocument();
});
it("tela reconta abertura preservando contagem do operador", async () => {
  const opened = await createCashMock(admin()).open({
    unitId: admin().activeUnitId!,
    registerId: cid(102),
    countedAmount: "10",
  });
  mount(<ApprovalsPage />, manager());
  await userEvent.click(
    await screen.findByRole("button", { name: new RegExp(`Conferir sessão de ${admin().user.name} em`) }),
  );
  const d = screen.getByRole("dialog");
  await userEvent.click(await within(d).findByRole("button", { name: "Recontar abertura" }));
  fireEvent.change(within(d).getByLabelText("Dinheiro recontado"), { target: { value: "12,00" } });
  fireEvent.change(within(d).getByLabelText("Justificativa da conferência"), {
    target: { value: "Outra contagem presencial" },
  });
  await confirm("Confirmar decisão do caixa", d);
  await screen.findByText("Decisão registrada e caixa atualizado.");
  expect(getCommerceStore(admin()).sessions.find((s) => s.id === opened.id)).toMatchObject({
    status: "open",
    openingCounted: "10.00",
    openingReviewedCounted: "12.00",
  });
});
it("terceira pessoa troca forma da devolução; formulário limpa chave ao mudar para dinheiro", async () => {
  const { sale, api } = await refundSale("cash");
  const refund = await requestRefund(sale);
  mount(<ApprovalsPage />, admin());
  await userEvent.click(
    await screen.findByRole("button", { name: `Trocar forma da devolução da venda ${sale.number}` }),
  );
  const d = screen.getByRole("dialog");
  await userEvent.selectOptions(within(d).getByLabelText("Nova forma"), "pix");
  const key = within(d).getByLabelText("Chave PIX do pagador");
  expect(key).toHaveAttribute("autocomplete", "off");
  fireEvent.change(key, { target: { value: "sintetico@example.test" } });
  fireEvent.change(within(d).getByLabelText("Motivo da troca de forma"), { target: { value: "Cliente prefere PIX" } });
  await confirm("Confirmar troca da devolução", d);
  await screen.findByText("Forma de devolução atualizada.");
  const rerouted = (await api.get(sale.id)).refunds.find((r) => r.id !== refund.id)!;
  expect(rerouted).toMatchObject({ method: "pix", status: "pending", pixKeyMasked: "•••• test" });
  cleanup();
  mount(<RerouteForm refund={rerouted} onSave={vi.fn()} />, admin());
  await userEvent.selectOptions(screen.getByLabelText("Nova forma"), "pix");
  fireEvent.change(screen.getByLabelText("Chave PIX do pagador"), { target: { value: "nao-reter@example.test" } });
  await userEvent.selectOptions(screen.getByLabelText("Nova forma"), "cash");
  expect(screen.queryByLabelText("Chave PIX do pagador")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Motivo da troca de forma"), { target: { value: "Cliente voltou ao caixa" } });
  await confirm("Confirmar troca da devolução");
  await screen.findByText("Alterações salvas com sucesso.");
  expect((await api.get(sale.id)).refunds.at(-1)).toMatchObject({ method: "cash", pixKeyMasked: null });
  expect(JSON.stringify(getCommerceStore(admin()))).not.toContain("nao-reter");
});
it("busca usa PatientListItem e rascunho salvo mostra nomes sem patients.get", async () => {
  const get = vi.fn(() => {
    throw new Error("Não abrir cadastro");
  });
  vi.spyOn(patientData, "createPatientsData").mockImplementation((session) => ({
    ...createPatientsMock(session),
    get,
  }));
  const draft = await createSalesMock(reception()).create(input());
  mount(<SaleFormPage id={draft.id} />);
  expect(await screen.findByRole("combobox", { name: "Pagador" })).toHaveTextContent(payer().fullName);
  fireEvent.change(screen.getByLabelText("Buscar pagador por nome"), { target: { value: "Ana Família" } });
  await screen.findByText("1 resultados encontrados.");
  await userEvent.click(screen.getByRole("combobox", { name: "Pagador" }));
  await userEvent.click(screen.getByRole("option", { name: "Ana Família Exemplo" }));
  expect(get).not.toHaveBeenCalled();
});
it("telefone só é exigido na confirmação com link condicionado à edição de pacientes", async () => {
  const person = payer();
  const id = person.id;
  person.phones = [];
  const draft = await createSalesMock(reception()).create({ ...input(), payerPersonId: id });
  mount(<SaleFormPage id={draft.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Confirmar venda" }));
  await confirm("Confirmar operação", screen.getByRole("dialog"));
  expect(await screen.findByRole("link", { name: "Completar cadastro" })).toHaveAttribute("href", "/pacientes");
  expect(screen.getByText(C.problemCodeInfo("sale.payer_incomplete").message)).toBeVisible();
});
it("Financeiro consulta caixas sem fila clínica ou ações de aprovar", async () => {
  mount(<ApprovalsPage />, getMockSession("financeiro"));
  await userEvent.click(await screen.findByRole("button", { name: /^Conferir sessão de Davi Exemplo em/ }));
  await within(screen.getByRole("dialog")).findByText(/Contagem cega: o esperado/);
  expect(screen.queryByRole("table", { name: "Valores da conferência" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Fechar à força" })).not.toBeInTheDocument();
  expect(screen.queryByText("Fila de pedidos")).not.toBeInTheDocument();
});
it.each(["opening_review", "recount", "submitted"] as const)(
  "sessão %s não oferece atalho Abrir caixa",
  async (status) => {
    const sale = await confirmed();
    getCommerceStore(admin()).sessions.find((r) => r.id === cid(600))!.status = status;
    mount(<PaymentForm sale={sale} onSave={vi.fn()} />);
    await screen.findByText(/É necessário um caixa aberto/);
    expect(screen.queryByRole("link", { name: "Abrir caixa" })).not.toBeInTheDocument();
  },
);
it("vigência usa calendário e hora da unidade, sem entrada ISO", async () => {
  mount(<PricesPage />, admin());
  await userEvent.click(await screen.findByRole("button", { name: "Novo preço" }));
  const d = screen.getByRole("dialog");
  await within(d).findByRole("button", { name: "Data da vigência" });
  expect(within(d).getByLabelText("Hora da vigência")).toHaveAttribute("type", "time");
  expect(within(d).queryByText(/2026-12-01T/)).not.toBeInTheDocument();
  expect(unitDateTime(new Date(2026, 11, 1), "09:30", "America/Maceio")).toBe("2026-12-01T12:30:00.000Z");
});
it("plano que deixa de usar PIX apaga a chave antes do envio", async () => {
  const api = createSalesMock(reception());
  const draft = await confirmed();
  await api.pay(draft.id, { method: "cash", amount: "50", tendered: "50" });
  const sale = await api.pay(draft.id, { method: "pix", amount: "50", pixE2eId: `E${"9".repeat(31)}` });
  mount(<CancellationForm sale={sale} onSave={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(/Doses a cancelar/), { target: { value: "1" } });
  const pixAmount = screen.getByLabelText(`Devolver do recibo ${sale.payments[1]!.receiptNumber}`);
  fireEvent.change(pixAmount, { target: { value: "50,00" } });
  fireEvent.change(screen.getByLabelText("Chave PIX do pagador"), { target: { value: "nao-reter@example.test" } });
  fireEvent.change(pixAmount, { target: { value: "0,00" } });
  fireEvent.change(screen.getByLabelText(`Devolver do recibo ${sale.payments[0]!.receiptNumber}`), {
    target: { value: "50,00" },
  });
  fireEvent.change(screen.getByLabelText("Motivo do cancelamento"), { target: { value: "Desistência parcial" } });
  expect(screen.queryByLabelText("Chave PIX do pagador")).not.toBeInTheDocument();
  await confirm("Enviar pedido de cancelamento");
  await screen.findByText("Alterações salvas com sucesso.");
  expect((await api.get(sale.id)).requests[0]!.hasPixKey).toBe(false);
});

vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
}));
