import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { CashReview } from "@/features/cash/review";
import { CashPage } from "@/features/cash/session";
import { ApprovalsPage } from "@/features/sales/approvals";
import { SalesListPage } from "@/features/sales/list";
import { PaymentForm } from "@/features/sales/payment";
import { Receipt } from "@/features/sales/receipt";
import { RerouteForm } from "@/features/sales/requests";
import { FinanceSettingsPage } from "@/features/finance/settings";
import { createCashMock } from "@/mocks/commerce/cash";
import { createSalesMock } from "@/mocks/commerce/sales";
import { commerceMockControls, getCommerceStore } from "@/mocks/commerce/store";
import { getMockSession } from "@/mocks/session";
import * as cashData from "@/features/cash/data";
import * as salesData from "@/features/sales/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
import { admin, reception, manager, reset, confirmed, cid, invariants } from "./fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/vendas/aprovacoes",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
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
  const view = within(scope),
    check = view.getByLabelText("Conferi os dados e confirmo esta operação");
  if (!(check as HTMLInputElement).checked) await userEvent.click(check);
  await userEvent.click(view.getByRole("button", { name: label }));
}
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function pending(amount = "20") {
  const r = await createCashMock(reception()).supply(cid(600), { amount, note: "Troco solicitado" });
  return r.supplies.at(-1)!;
}

it.each(["open", "recount"] as const)(
  "20: conferência %s nunca consulta relatório nem põe valores em DOM; erro e resultado depois de fechar",
  async (status) => {
    getCommerceStore(admin()).sessions.find((r) => r.id === cid(600))!.status = status;
    const api = createCashMock(manager()),
      report = vi.spyOn(api, "report");
    vi.spyOn(cashData, "createCashData").mockReturnValue(api);
    mount(<CashReview />, manager());
    await userEvent.click(await screen.findByRole("button", { name: /^Conferir sessão de Davi/ }));
    const d = screen.getByRole("dialog");
    await userEvent.click(await within(d).findByRole("button", { name: "Fechar à força" }));
    expect(report).not.toHaveBeenCalled();
    expect(within(d).queryByRole("table")).not.toBeInTheDocument();
    expect(d.outerHTML).not.toMatch(/300[.,]00|100[.,]00|closingExpected|openingExpected/);
    change("Dinheiro recontado", "295,00");
    change("Justificativa da conferência", "Operador encerrou o dia");
    await confirm("Confirmar decisão do caixa", d);
    expect(await screen.findByText(C.problemCodeInfo("cash.session_active").message)).toBeVisible();
    commerceMockControls.now = "2026-11-15T04:00:00Z";
    await confirm("Confirmar decisão do caixa", d);
    expect(
      await screen.findByText(/Caixa fechado à força. Esperado: R\$ 300,00 · Contado: R\$ 295,00/),
    ).toHaveTextContent(/Diferença: -R\$ 5,00/);
  },
);
it("21: operador pede, vê aguardando entrega e recebe mensagem do catálogo ao fechar", async () => {
  mount(<CashPage />);
  await userEvent.click(await screen.findByRole("button", { name: "Suprimento" }));
  change("Valor da transferência", "20,00");
  change("Nota da transferência", "Troco solicitado");
  await confirm("Confirmar transferência", screen.getByRole("dialog"));
  expect(
    await screen.findByText("Suprimento solicitado. O dinheiro chega quando outra pessoa entregar."),
  ).toBeVisible();
  expect(screen.getByText(/R\$ 20,00 · Aguardando entrega/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Fechar caixa" }));
  change("Dinheiro contado após a sangria final", "300,00");
  await confirm("Enviar contagem", screen.getByRole("dialog"));
  expect(await screen.findByText(C.problemCodeInfo("cash.supply_pending").message)).toBeVisible();
});
it.each(["deliver", "refuse"])("21: conferente pode %s com valor fixo e recusa exige nota", async (action) => {
  const t = await pending();
  const api = createCashMock(manager()),
    receive = vi.spyOn(api, "receiveTransfer");
  vi.spyOn(cashData, "createCashData").mockReturnValue(api);
  mount(<CashReview />, manager());
  await userEvent.click(await screen.findByRole("button", { name: action === "deliver" ? "Entregar" : "Recusar" }));
  const label = action === "deliver" ? "Confirmar entrega" : "Confirmar recusa";
  if (action === "refuse") {
    await confirm(label, screen.getByRole("dialog"));
    expect(await screen.findByLabelText("Motivo da recusa")).toHaveAttribute("aria-invalid", "true");
    expect(receive).not.toHaveBeenCalled();
    change("Motivo da recusa", "Cofre indisponível");
  }
  await confirm(label, screen.getByRole("dialog"));
  await waitFor(() =>
    expect(receive).toHaveBeenCalledWith(t.id, {
      receivedAmount: action === "deliver" ? "20.00" : "0.00",
      note: action === "deliver" ? null : "Cofre indisponível",
    }),
  );
  expect(
    await screen.findByText(
      action === "deliver"
        ? "Suprimento entregue e saldo do caixa atualizado."
        : "Suprimento recusado. A justificativa está disponível para o operador.",
    ),
  ).toBeVisible();
});
it.each([
  "cash.self_confirmation",
  "finance.insufficient_balance",
  "cash.session_not_open",
  "cash.session_day_over",
] as const)("21: entrega mostra mensagem %s", async (code) => {
  await pending();
  const api = createCashMock(manager());
  vi.spyOn(api, "receiveTransfer").mockRejectedValue(new ProblemError(problemFromCode(code)));
  vi.spyOn(cashData, "createCashData").mockReturnValue(api);
  mount(<CashReview />, manager());
  await userEvent.click(await screen.findByRole("button", { name: "Entregar" }));
  await confirm("Confirmar entrega", screen.getByRole("dialog"));
  expect(await screen.findByText(C.problemCodeInfo(code).message)).toBeVisible();
});
it.each(["20", "0"])("21: operador vê entrega/recusa de %s e sua nota", async (receivedAmount) => {
  const t = await pending();
  await createCashMock(manager()).receiveTransfer(t.id, { receivedAmount, note: "Nota da outra pessoa" });
  mount(<CashPage />);
  expect(
    await screen.findByText(receivedAmount === "0" ? /R\$ 20,00 · Recusado/ : /R\$ 20,00 · Entregue/),
  ).toBeVisible();
  expect(screen.getByText("Nota da outra pessoa")).toBeVisible();
});
it("21: autor não confirma seu pedido; alerta novo aparece na lista de vendas", async () => {
  await pending();
  const s = { ...reception(), permissions: admin().permissions, networkPermissions: admin().networkPermissions };
  const view = mount(<CashReview />, s);
  expect(await screen.findByText("Quem pediu não confirma o próprio suprimento.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Entregar" })).not.toBeInTheDocument();
  view.unmount();
  mount(<SalesListPage />, manager());
  expect(await screen.findByText(/Suprimento aguardando entrega/)).toBeVisible();
});
async function request(kind: "payment_correction" | "cancellation", receiver = manager()) {
  await createCashMock(receiver).open({ unitId: receiver.activeUnitId!, registerId: cid(102), countedAmount: "0" });
  const sale = await confirmed();
  const paid = await createSalesMock(receiver).pay(sale.id, { method: "cash", amount: "100", tendered: "100" });
  return createSalesMock(reception()).createRequest(
    sale.id,
    kind === "payment_correction"
      ? {
          kind,
          version: paid.version,
          paymentId: paid.payments[0]!.id,
          reason: "Corrigir recebimento",
        }
      : {
          kind,
          version: paid.version,
          items: [{ itemId: paid.items[0]!.id, quantity: 1 }],
          refundPlan: [{ paymentId: paid.payments[0]!.id, amount: "50", method: "cash" }],
          reason: "Cancelar unidade",
        },
  );
}
it.each(["payment_correction", "cancellation"] as const)(
  "22: %s recebido pela pessoa oculta Aprovar e mantém Rejeitar",
  async (kind) => {
    await request(kind);
    mount(<ApprovalsPage />, manager());
    const notice = await screen.findByText("Você recebeu este pagamento: outra pessoa decide.");
    const card = notice.closest("article")!;
    expect(within(card).queryByRole("button", { name: "Aprovar pedido" })).not.toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Rejeitar pedido" })).toBeVisible();
  },
);
it("22: cancelamento a pessoa não lê vendas nem avisa que falta fatura", async () => {
  const req = await request("cancellation");
  const api = createSalesMock(manager());
  const get = vi.spyOn(api, "get");
  const list = vi.spyOn(api, "list");
  vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
  mount(<ApprovalsPage />, manager());
  const heading = await screen.findByRole("heading", { name: `Cancelamento com devolução · Venda ${req.saleNumber}` });
  const card = within(heading.closest("article")!);
  expect(card.queryByRole("button", { name: "Aprovar pedido" })).not.toBeInTheDocument();
  expect(card.queryByText(/Fatura indisponível/)).not.toBeInTheDocument();
  expect(get).not.toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
});
it("22: recusa da API mostra detail mesmo quando a tela não sabia do recebedor", async () => {
  await request("payment_correction", admin());
  const api = createSalesMock(manager());
  vi.spyOn(api, "approveRequest").mockRejectedValue(
    new ProblemError(
      problemFromCode("sale.self_approval", { detail: "Você recebeu este pagamento: decisão de outra pessoa." }),
    ),
  );
  vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
  mount(<ApprovalsPage />, manager());
  const heading = await screen.findByRole("heading", { name: /Correção de pagamento/ });
  await userEvent.click(within(heading.closest("article")!).getByRole("button", { name: "Aprovar pedido" }));
  await confirm("Confirmar decisão", screen.getByRole("dialog"));
  expect(await screen.findByText("Você recebeu este pagamento: decisão de outra pessoa.")).toBeVisible();
});
it("23: troca consulta somente a venda escolhida ao abrir e impede o aprovador", async () => {
  const req = await request("cancellation", manager());
  await createSalesMock(admin()).approveRequest(req.id, { saleVersion: req.saleVersion });
  const refund = (await createSalesMock(reception()).get(req.saleId)).refunds[0]!;
  const api = createSalesMock(admin());
  const get = vi.spyOn(api, "get");
  vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
  const view = mount(<ApprovalsPage />, admin());
  const open = await screen.findByRole("button", { name: `Trocar forma da devolução da venda ${refund.saleNumber}` });
  expect(get).not.toHaveBeenCalled();
  await userEvent.click(open);
  expect(await screen.findByText("Outra pessoa deve trocar a forma desta devolução.")).toBeVisible();
  expect(get).toHaveBeenCalledExactlyOnceWith(refund.saleId);
  expect(screen.queryByRole("button", { name: "Confirmar troca da devolução" })).not.toBeInTheDocument();
  view.unmount();
  mount(<RerouteForm refund={refund} onSave={vi.fn()} />, admin());
  change("Motivo da troca de forma", "Cliente quer outra forma");
  await confirm("Confirmar troca da devolução");
  expect(
    await screen.findByText("Você aprovou este cancelamento: a troca da forma da devolução é feita por outra pessoa."),
  ).toBeVisible();
});
it("24: despesa mostra detail do teto e comprovante repetido no relatório submetido", async () => {
  const api = createCashMock(reception());
  let r = (await api.current({ unitId: reception().activeUnitId! })).session!;
  for (const documentNumber of ["NF 1", "nf 1", "NF 3"])
    r = await api.expense(r.id, {
      amount: "100",
      categoryId: cid(407),
      description: "Despesa sintética",
      documentNumber,
    });
  const view = mount(<CashPage />);
  await userEvent.click(await screen.findByRole("button", { name: "Despesa do caixa" }));
  change("Valor da despesa", "0,01");
  change("Descrição da despesa", "Mais uma despesa");
  change("Número do comprovante", "NF 4");
  await userEvent.selectOptions(screen.getByLabelText("Categoria"), cid(407));
  await confirm("Confirmar despesa", screen.getByRole("dialog"));
  expect(
    (
      await screen.findAllByText(
        "As despesas desta sessão passariam do teto de R$ 300,00 (3× o limite por lançamento).",
      )
    )[0],
  ).toBeVisible();
  view.unmount();
  await api.submit(r.id, { version: r.version, countedAmount: "0" });
  mount(<CashReview />, manager());
  await userEvent.click(await screen.findByRole("button", { name: /^Conferir sessão de Davi/ }));
  expect(await screen.findAllByText("Comprovante repetido na unidade")).toHaveLength(2);
});
it.each([
  ["Tolerância do fechamento do caixa", "10,01", "10,00"],
  ["Limite por despesa do caixa", "1.000,01", "1.000,00"],
])("25: configurações mantêm erro no campo %s", async (label, value, cap) => {
  mount(<FinanceSettingsPage />, getMockSession("financeiro"));
  await userEvent.click(await screen.findByRole("button", { name: "Alterar" }));
  await screen.findByLabelText(label!);
  change(label!, value!);
  await confirm("Salvar configurações financeiras");
  await waitFor(() => expect(screen.getByLabelText(label!)).toHaveAttribute("aria-invalid", "true"));
  expect(screen.getAllByText(new RegExp(`Acima de R\\$ ${cap!.replaceAll(".", "\\.")}`)).length).toBeGreaterThan(0);
});
it("26: recibo exibe Vacina sem separadores ou rótulos vazios, também na impressão", async () => {
  const api = createSalesMock(reception());
  const sale = await confirmed();
  const paid = await api.pay(sale.id, { method: "cash", amount: "100", tendered: "100" });
  const receipt = await api.printPaymentReceipt(sale.id, paid.payments[0]!.id);
  receipt.items = [{ itemName: "Vacina", beneficiaryName: null, quantity: 1, total: "100.00" }];
  const view = mount(<Receipt receipt={receipt} onClose={vi.fn()} />);
  expect(screen.getAllByText("Vacina · 1 dose(s)/unidade(s) · R$ 100,00")).toHaveLength(2);
  expect(document.body.textContent).not.toMatch(/·\s*·|Beneficiário:\s*·/);
  view.unmount();
  expect(document.body).not.toHaveClass("commerce-printing");
});

it.each([
  ["2026-12-23", "2026-12-28"],
  ["2026-12-30", "2027-01-04"],
])("27: pagamento no cartão em %s agenda o recebível após o recesso bancário", async (day, expected) => {
  commerceMockControls.now = `${day}T15:00:00Z`;
  const sale = await confirmed(),
    onSave = vi.fn();
  mount(<PaymentForm sale={sale} onSave={onSave} />);
  await screen.findByLabelText("Forma de pagamento");
  await userEvent.selectOptions(screen.getByLabelText("Forma de pagamento"), "debit_card");
  await userEvent.selectOptions(screen.getByLabelText("Maquininha"), cid(450));
  change("NSU", "CALENDAR01");
  await confirm("Confirmar recebimento");
  expect(await screen.findByText("Alterações salvas com sucesso.")).toBeVisible();
  expect(screen.getByText("O cartão fica a confirmar até a baixa do adquirente pelo Financeiro.")).toBeVisible();
  expect(onSave).toHaveBeenCalledOnce();
  const paymentId = onSave.mock.calls[0]![0].payments[0].id;
  expect(getCommerceStore(admin()).titles.find((t) => t.paymentId === paymentId)?.dueOn).toBe(expected);
});
