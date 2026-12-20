import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { createSalesMock } from "@/mocks/commerce/sales";
import { createCashMock } from "@/mocks/commerce/cash";
import { getCommerceStore } from "@/mocks/commerce/store";
import * as salesData from "@/features/sales/data";
import { SalesReportsPage } from "@/features/sales/reports";
import { SaleDetailPage } from "@/features/sales/detail";
import { SaleFormPage } from "@/features/sales/form";
import { ApprovalsPage, PRICE_CHANGED_MESSAGE } from "@/features/sales/approvals";
import { CashPage } from "@/features/cash/session";
import { CashReview } from "@/features/cash/review";
import { CancellationForm } from "@/features/sales/requests";
import { PaymentForm } from "@/features/sales/payment";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
import { admin, reception, manager, reset, confirmed, input, cid } from "./fixtures";
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/vendas/relatorios",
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
afterEach(() => {
  vi.useRealTimers();
});
function mount(node: ReactNode, session = reception()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
async function confirm(label: string, scope = document.body) {
  const view = within(scope);
  const check = view.getByLabelText("Conferi os dados e confirmo esta operação");
  if (check.getAttribute("data-state") !== "checked") await userEvent.click(check);
  await userEvent.click(view.getByRole("button", { name: label }));
}
function reportsMock() {
  const api = createSalesMock(manager());
  vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
  return vi.spyOn(api, "summary");
}

it("relatório inicia hoje no fuso da unidade e restringe grupos e navegação pela permissão", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-15T01:00:00Z"));
  const summary = reportsMock().mockResolvedValue({ groupBy: "day", rows: [], total: "0.00" });
  mount(<SalesReportsPage />);
  await screen.findByText("Nenhum movimento no período");
  expect(screen.getByLabelText("De")).toHaveValue("2026-11-14");
  expect(screen.getByLabelText("Até")).toHaveValue("2026-11-14");
  expect(summary).toHaveBeenCalledWith({
    unitId: reception().activeUnitId,
    from: "2026-11-14",
    to: "2026-11-14",
    groupBy: "day",
  });
  expect(
    within(screen.getByLabelText("Agrupamento"))
      .getAllByRole("option")
      .filter((o) => (o as HTMLOptionElement).value),
  ).toHaveLength(2);
  expect(screen.getByRole("link", { name: "Relatórios" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByText(/contagem cega/)).toBeVisible();
});
it("sem sales.read não consulta nem mostra navegação do relatório", () => {
  const summary = reportsMock();
  mount(<SalesReportsPage />, { ...reception(), permissions: [] });
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Relatórios" })).not.toBeInTheDocument();
  expect(summary).not.toHaveBeenCalled();
});
it.each(C.SALES_SUMMARY_GROUPS)(
  "relatório %s tem caption, região focável, totais e colunas corretas",
  async (groupBy) => {
    const received = groupBy === "method" || groupBy === "operator";
    reportsMock().mockImplementation(async (q) => ({
      groupBy: q.groupBy,
      total: q.groupBy === "cash_differences" ? "-5.00" : "100.00",
      rows: [
        {
          key: "example",
          label: "Exemplo sintético",
          count: 2,
          total: q.groupBy === "cash_differences" ? "-5.00" : "100.00",
          refunded: ["method", "operator"].includes(q.groupBy) ? "25.00" : null,
        },
      ],
    }));
    mount(<SalesReportsPage />, manager());
    await screen.findByRole("table");
    expect(
      within(screen.getByLabelText("Agrupamento"))
        .getAllByRole("option")
        .filter((o) => (o as HTMLOptionElement).value),
    ).toHaveLength(6);
    await userEvent.selectOptions(screen.getByLabelText("Agrupamento"), groupBy);
    await userEvent.click(screen.getByRole("button", { name: "Consultar relatório" }));
    const table = await screen.findByRole("table", { name: C.SALES_SUMMARY_GROUP_LABELS[groupBy] });
    expect(screen.getByRole("region", { name: C.SALES_SUMMARY_GROUP_LABELS[groupBy] })).toHaveAttribute(
      "tabindex",
      "0",
    );
    expect(table.querySelector("tfoot")).toHaveTextContent("Total geral");
    if (received) {
      expect(within(table).getByRole("columnheader", { name: "Devolvido" })).toBeVisible();
      expect(within(table).getAllByText("R$ 75,00")).toHaveLength(2);
    } else expect(within(table).queryByRole("columnheader", { name: "Líquido" })).not.toBeInTheDocument();
    if (groupBy === "cash_differences") {
      expect(within(table).getAllByText("−R$ 5,00 · falta")).toHaveLength(2);
      expect(within(table).getAllByText("−R$ 5,00 · falta")[0]).toHaveClass("text-danger");
    }
  },
);
it("relatório mostra carregamento, erro e nova tentativa", async () => {
  let reject!: (reason: unknown) => void;
  const summary = reportsMock()
    .mockImplementationOnce(
      () =>
        new Promise((_, no) => {
          reject = no;
        }),
    )
    .mockResolvedValue({ groupBy: "day", rows: [], total: "0.00" });
  mount(<SalesReportsPage />, manager());
  expect(screen.getByText("Carregando dados…")).toBeVisible();
  reject(new ProblemError(problemFromCode("internal_error")));
  await screen.findByText(C.problemCodeInfo("internal_error").message);
  await userEvent.click(screen.getByRole("button", { name: /Recarregar/ }));
  await screen.findByText("Nenhum movimento no período");
  expect(summary).toHaveBeenCalledTimes(2);
});
it.each([
  ["2025-11-13", "2026-11-14", "De"],
  ["2026-11-14", "2026-11-13", "Até"],
])("período inválido %s/%s aponta o campo %s", async (from, to, field) => {
  const summary = reportsMock().mockResolvedValue({ groupBy: "day", rows: [], total: "0.00" });
  mount(<SalesReportsPage />);
  await screen.findByText("Nenhum movimento no período");
  fireEvent.change(screen.getByLabelText("De"), { target: { value: from } });
  fireEvent.change(screen.getByLabelText("Até"), { target: { value: to } });
  await userEvent.click(screen.getByRole("button", { name: "Consultar relatório" }));
  await waitFor(() => expect(screen.getByLabelText(field!)).toHaveAttribute("aria-invalid", "true"));
  expect(summary).toHaveBeenCalledTimes(1);
});
it("recibos e comprovantes só aparecem com sales.write; corrigido tem aviso", async () => {
  const api = createSalesMock(reception());
  const sale = await confirmed();
  const paid = await api.pay(sale.id, { method: "cash", amount: "100", tendered: "100" });
  const req = await api.createRequest(sale.id, {
    kind: "cancellation",
    version: paid.version,
    items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
    refundPlan: [{ paymentId: paid.payments[0]!.id, method: "cash", amount: "50" }],
    reason: "Cancelar unidade",
  });
  await createSalesMock(manager()).approveRequest(req.id, { saleVersion: req.saleVersion });
  await api.executeRefund((await api.get(sale.id)).refunds[0]!.id, {});
  mount(<SaleDetailPage id={sale.id} />, getMockSession("auditor"));
  await screen.findByRole("heading", { name: /^Recibo / });
  expect(screen.queryByRole("button", { name: /^Recibo / })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Comprovante da devolução/ })).not.toBeInTheDocument();
});
it("recibo corrigido mostra o motivo da anulação no lugar de imprimir", async () => {
  const api = createSalesMock(reception());
  const sale = await confirmed();
  const paid = await api.pay(sale.id, { method: "cash", amount: "100", tendered: "100" });
  const req = await api.createRequest(sale.id, {
    kind: "payment_correction",
    version: paid.version,
    paymentId: paid.payments[0]!.id,
    reason: "Valor incorreto",
  });
  await createSalesMock(manager()).approveRequest(req.id, { saleVersion: req.saleVersion });
  mount(<SaleDetailPage id={sale.id} />);
  expect(await screen.findByText("Recibo anulado pela correção")).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Recibo / })).not.toBeInTheDocument();
});
it.each(["Sangria para o cofre", "Suprimento"])("%s mostra erro de nota do contrato no campo", async (action) => {
  mount(<CashPage />);
  await userEvent.click(await screen.findByRole("button", { name: action }));
  const field = screen.getByLabelText("Nota da transferência");
  fireEvent.change(screen.getByLabelText("Valor da transferência"), { target: { value: "1,00" } });
  await confirm("Confirmar transferência", screen.getByRole("dialog"));
  await waitFor(() => expect(field).toHaveAttribute("aria-invalid", "true"));
  const parsed = C.CashTransferCreateRequestSchema.safeParse({ amount: "1", note: "" });
  expect(parsed.success).toBe(false);
  if (!parsed.success)
    expect(field).toHaveAccessibleDescription(
      expect.stringContaining(parsed.error.issues.find((i) => i.path[0] === "note")!.message),
    );
});
it("recebimento de sangria limita valor no campo receivedAmount", async () => {
  mount(<CashReview />, manager());
  await userEvent.click((await screen.findAllByRole("button", { name: "Confirmar recebimento no cofre" }))[0]!);
  const amount = screen.getByLabelText("Valor recebido no cofre");
  expect(amount).toHaveAccessibleDescription(/Informe até/);
  fireEvent.change(amount, { target: { value: "9999,00" } });
  await confirm("Confirmar valor recebido", screen.getByRole("dialog"));
  await waitFor(() => expect(amount).toHaveAttribute("aria-invalid", "true"));
  expect(amount).toHaveAccessibleDescription(/não pode ultrapassar/);
});
it("recontagem recusada mostra detail e mantém só Conferir fechamento", async () => {
  const cash = createCashMock(reception());
  const current = (await cash.current({ unitId: reception().activeUnitId! })).session!;
  await cash.submit(current.id, { version: current.version, countedAmount: "0" });
  await cash.open({ unitId: reception().activeUnitId!, registerId: cid(102), countedAmount: "0" });
  mount(<CashReview />, manager());
  await userEvent.click(
    (await screen.findAllByRole("button", { name: new RegExp(`Conferir sessão de ${reception().user.name}`) }))[0]!,
  );
  await userEvent.click(await screen.findByRole("button", { name: "Pedir recontagem" }));
  fireEvent.change(screen.getByLabelText("Justificativa da conferência"), { target: { value: "Recontar fechamento" } });
  await confirm("Confirmar decisão do caixa", screen.getByRole("dialog"));
  await screen.findByText(/O operador já abriu outro caixa/);
  expect(screen.queryByRole("button", { name: "Pedir recontagem" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Conferir fechamento" })).toBeVisible();
});
it("chave PIX explica formatos e aponta erro no campo", async () => {
  const api = createSalesMock(reception());
  const sale = await confirmed();
  const paid = await api.pay(sale.id, { method: "pix", amount: "100", pixE2eId: `E${"4".repeat(31)}` });
  mount(<CancellationForm sale={paid} onSave={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(/Doses a cancelar/), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText(/^Devolver do recibo/), { target: { value: "50,00" } });
  fireEvent.change(screen.getByLabelText("Motivo do cancelamento"), { target: { value: "Uma unidade" } });
  const key = screen.getByLabelText("Chave PIX do pagador");
  expect(key).toHaveAccessibleDescription(/CPF, CNPJ, telefone com \+55, e-mail ou chave aleatória/);
  fireEvent.change(key, { target: { value: "texto livre" } });
  await confirm("Enviar pedido de cancelamento");
  await waitFor(() => expect(key).toHaveAttribute("aria-invalid", "true"));
});
it("preço alterado na aprovação explica como corrigir e oferece somente rejeitar", async () => {
  const sale = await confirmed(reception(), { saleDiscount: { kind: "percent", value: "10" } });
  getCommerceStore(admin())
    .prices.filter((p) => p.itemId === cid(500))
    .forEach((p) => {
      p.price = "60.00";
    });
  mount(<ApprovalsPage />, manager());
  const article = (await screen.findAllByText("Percentual efetivo: 10,00%"))[0]!.closest("article")!;
  await userEvent.click(within(article).getByRole("button", { name: "Aprovar pedido" }));
  await confirm("Confirmar decisão", screen.getByRole("dialog"));
  await screen.findAllByText(PRICE_CHANGED_MESSAGE);
  const updated = screen.getAllByText("Percentual efetivo: 10,00%")[0]!.closest("article")!;
  expect(within(updated).queryByRole("button", { name: "Aprovar pedido" })).not.toBeInTheDocument();
  expect(within(updated).getByRole("button", { name: "Rejeitar pedido" })).toBeVisible();
  expect((await createSalesMock(reception()).get(sale.id)).status).toBe("awaiting_approval");
});
it("prévia alerta que 15,01 sobre 300 passa de 5 por cento", async () => {
  const sale = await createSalesMock(reception()).create(
    input({
      items: [{ itemKind: "service", itemId: cid(500), quantity: 6 }],
      saleDiscount: { kind: "amount", value: "15.01" },
    }),
  );
  mount(<SaleFormPage id={sale.id} />);
  expect(await screen.findByText(/acima da sua alçada/)).toBeVisible();
  expect(screen.queryByText(/Dentro da sua alçada/)).not.toBeInTheDocument();
});
it("parcela de zero mostra erro em installments", async () => {
  const sale = await confirmed();
  mount(<PaymentForm sale={sale} onSave={vi.fn()} />);
  await userEvent.selectOptions(await screen.findByLabelText("Forma de pagamento"), "credit_card");
  await userEvent.selectOptions(await screen.findByLabelText("Maquininha"), cid(450));
  fireEvent.change(screen.getByLabelText("Valor a receber"), { target: { value: "0,01" } });
  fireEvent.change(screen.getByLabelText("NSU"), { target: { value: "TINYSCREEN" } });
  await userEvent.selectOptions(screen.getByLabelText("Modo do crédito"), "installment_merchant");
  const installments = screen.getByLabelText("Parcelas");
  fireEvent.change(installments, { target: { value: "3" } });
  await confirm("Confirmar recebimento");
  await waitFor(() => expect(installments).toHaveAttribute("aria-invalid", "true"));
});

it("relatório informa falta de permissão retornada pela API", async () => {
  reportsMock().mockRejectedValue(new ProblemError(problemFromCode("access.forbidden")));
  mount(<SalesReportsPage />, manager());
  expect(await screen.findByText(C.problemCodeInfo("access.forbidden").message)).toBeVisible();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
});
it("diferença positiva identifica sobra por texto e sinal", async () => {
  reportsMock().mockResolvedValue({
    groupBy: "cash_differences",
    rows: [{ key: "cashier", label: "Operador sintético", count: 1, total: "5.00", refunded: null }],
    total: "5.00",
  });
  mount(<SalesReportsPage />, manager());
  expect(await screen.findAllByText("+R$ 5,00 · sobra")).toHaveLength(2);
});

vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
}));
