import { createRequire } from "node:module";
import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { OtherUnitSalesPage, OtherUnitPaymentForm } from "@/features/sales/other-unit";
import { PdvUnitsProvider } from "@/features/sales/pdv/rollout";
import { DeskProvider } from "@/features/sales/rollout";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
import { reset, confirmed, reception, cid } from "./fixtures";
const calls = vi.hoisted(() => ({
  find: vi.fn(),
  pay: vi.fn(),
  printPaymentReceipt: vi.fn(),
  salesFactory: vi.fn(),
  current: vi.fn(),
  options: vi.fn(),
  search: vi.fn(),
}));
vi.mock("@/features/sales/other-unit-data", () => ({ createOtherUnitSalesData: () => ({ find: calls.find }) }));
vi.mock("@/features/sales/data", () => ({
  createSalesData: (session: C.SessionContext) => {
    calls.salesFactory(session);
    return { pay: calls.pay, printPaymentReceipt: calls.printPaymentReceipt };
  },
}));
vi.mock("@/features/cash/data", () => ({ createCashData: () => ({ current: calls.current, options: calls.options }) }));
vi.mock("@/features/patients/data", () => ({ createPatientsData: () => ({ search: calls.search }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/vendas/outra-unidade",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
const unitId = reception().activeUnitId!;
const summary: C.SaleOtherUnitSummary = {
  id: cid(70),
  number: 4321,
  unit: { id: cid(71), name: "Ponta Verde sintética" },
  items: [{ itemName: "Vacina sintética", quantity: 2, total: "120.00" }],
  total: "120.00",
  paid: "20.00",
  openBalance: "100.00",
};
const payment: C.SalePayment = {
  id: cid(72),
  method: "cash",
  amount: "100.00",
  tendered: "100.00",
  change: "0.00",
  acquirerName: null,
  cardBrand: null,
  cardMode: null,
  installments: null,
  nsu: null,
  pixE2eId: null,
  bankReference: null,
  receiptNumber: 99,
  unitId,
  sessionId: cid(73),
  received: { at: "2026-11-29T12:00:00Z", userId: reception().user.id, name: "Operador sintético" },
  bankConfirmation: "not_applicable",
  corrected: null,
};
beforeAll(installBrowserMocks);
beforeEach(async () => {
  reset();
  vi.clearAllMocks();
  calls.find.mockResolvedValue({ items: [summary] });
  calls.current.mockResolvedValue({ session: { id: cid(73), status: "open", dayOver: false } });
  calls.options.mockResolvedValue({
    acquirers: [{ id: cid(74), name: "Maquininha sintética" }],
    pixReceivingConfigured: true,
  });
  calls.search.mockResolvedValue({
    items: [
      { id: cid(75), displayName: "Pagador sintético", status: "active", isPatient: true, cpfHint: "***.456.789-**" },
    ],
  });
  const sale = await confirmed();
  calls.pay.mockResolvedValue({
    ...sale,
    id: summary.id,
    unitId: summary.unit.id,
    unitName: summary.unit.name,
    paidTotal: "120.00",
    openBalance: "0.00",
    payments: [payment],
  });
  calls.printPaymentReceipt.mockResolvedValue({
    kind: "payment",
    number: 99,
    copy: false,
    unit: { name: "Serraria sintética", legalEntityName: "Empresa sintética", cnpj: "11222333000181" },
    saleNumber: 4321,
    payerName: "Pagador sintético",
    items: summary.items,
    method: "Dinheiro",
    amount: "100.00",
    change: "0.00",
    installments: null,
    saleTotal: "120.00",
    openBalance: "0.00",
    issuedAt: "2026-11-29T12:00:00Z",
    operatorName: "Operador sintético",
  });
});
afterEach(() => document.documentElement.classList.remove("dark"));
function mount(node: ReactNode, s = reception()) {
  return render(<SessionProvider session={s}>{node}</SessionProvider>);
}
const change = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name, { exact: true }), { target: { value } });
const click = (name: string) => userEvent.setup().click(screen.getByRole("button", { name }));
async function find(pdv = false) {
  if (pdv)
    mount(
      <PdvUnitsProvider units={[unitId]}>
        <DeskProvider units={[unitId]}>
          <OtherUnitSalesPage />
        </DeskProvider>
      </PdvUnitsProvider>,
    );
  else mount(<OtherUnitSalesPage />);
  change("Buscar pessoa que paga por nome", "Pagador");
  await waitFor(() => expect(calls.search).toHaveBeenCalledWith({ query: "Pagador" }));
  await userEvent.setup().click(screen.getByRole("combobox", { name: "Pessoa que paga" }));
  await userEvent.setup().click(await screen.findByRole("option", { name: "Pagador sintético" }));
  change("Número da venda", "4321");
  await click("Buscar venda");
}
async function paymentForm() {
  mount(<OtherUnitPaymentForm sale={summary} onPaid={vi.fn()} />);
  await screen.findByLabelText("Valor a receber");
}
async function confirmPayment() {
  await userEvent.setup().click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await click("Confirmar recebimento");
}
it("busca pela pessoa e número na unidade ativa e mostra só resumo e saldo", async () => {
  await find();
  await screen.findByRole("heading", { name: "Venda 4321" });
  expect(calls.find).toHaveBeenCalledWith({ unitId, number: 4321, personId: cid(75) });
  expect(screen.getByText("Ponta Verde sintética")).toBeVisible();
  expect(screen.getByText(/Vacina sintética · Quantidade: 2/)).toBeVisible();
  expect(screen.getByText(/100,00/)).toBeVisible();
  expect(screen.getByText(/registrada na auditoria/)).toBeVisible();
  expect(document.body.textContent).not.toContain("456.789");
  expect(document.body.textContent).not.toContain("CPF");
});
it("exibe lista vazia", async () => {
  calls.find.mockResolvedValue({ items: [] });
  await find();
  expect(
    await screen.findByText("Nenhuma venda deste número para esta pessoa nas outras unidades do mesmo CNPJ."),
  ).toBeVisible();
});
it("recebe com fachada da unidade ativa e abre recibo da unidade do caixa", async () => {
  await find();
  await screen.findByRole("button", { name: "Receber venda 4321" });
  await click("Receber venda 4321");
  await screen.findByLabelText("Valor a receber");
  await confirmPayment();
  await waitFor(() =>
    expect(calls.pay).toHaveBeenCalledWith(summary.id, { method: "cash", amount: "100.00", tendered: "100.00" }),
  );
  expect(calls.salesFactory).toHaveBeenCalledWith(expect.objectContaining({ activeUnitId: unitId }));
  expect(calls.current).toHaveBeenCalledWith({ unitId });
  await waitFor(() => expect(calls.printPaymentReceipt).toHaveBeenCalledWith(summary.id, payment.id));
  expect(await screen.findByRole("dialog", { name: "Recibo para impressão" })).toBeVisible();
  expect(within(screen.getByRole("dialog")).getByText(/Serraria sintética/)).toBeVisible();
  expect(screen.getByText("Venda quitada.")).toBeVisible();
});
it("falha do recibo permite tentar impressão sem repetir pagamento", async () => {
  calls.printPaymentReceipt.mockRejectedValueOnce(new ProblemError(problemFromCode("internal_error")));
  await find();
  await screen.findByRole("button", { name: "Receber venda 4321" });
  await click("Receber venda 4321");
  await screen.findByLabelText("Valor a receber");
  await confirmPayment();
  await screen.findByRole("alert");
  await click("Imprimir recibo do pagamento");
  await screen.findByRole("dialog", { name: "Recibo para impressão" });
  expect(calls.pay).toHaveBeenCalledTimes(1);
  expect(calls.printPaymentReceipt).toHaveBeenCalledTimes(2);
});
it("sessão fechada oferece link para caixa", async () => {
  calls.current.mockResolvedValue({ session: null });
  await find();
  await screen.findByRole("button", { name: "Receber venda 4321" });
  await click("Receber venda 4321");
  expect(await screen.findByRole("link", { name: "Abrir caixa" })).toHaveAttribute("href", "/caixa");
  expect(screen.queryByRole("button", { name: "Confirmar recebimento" })).not.toBeInTheDocument();
});
it("cash.session_required após abertura do formulário também oferece link", async () => {
  calls.pay.mockRejectedValue(new ProblemError(problemFromCode("cash.session_required")));
  await paymentForm();
  await confirmPayment();
  expect(await screen.findByRole("link", { name: "Abrir caixa" })).toHaveAttribute("href", "/caixa");
});
it("não recebe acima do saldo nem sem confirmação", async () => {
  await paymentForm();
  await click("Confirmar recebimento");
  expect(calls.pay).not.toHaveBeenCalled();
  change("Valor a receber", "101,00");
  change("Valor entregue pelo cliente", "120,00");
  await confirmPayment();
  expect(screen.getAllByText("O valor a receber não pode ultrapassar o saldo").length).toBeGreaterThan(0);
  expect(calls.pay).not.toHaveBeenCalled();
  change("Valor a receber", "50,00");
  await click("Confirmar recebimento");
  await waitFor(() =>
    expect(calls.pay).toHaveBeenCalledWith(summary.id, { method: "cash", amount: "50.00", tendered: "120.00" }),
  );
});
it.each(["pix", "bank_transfer", "debit_card", "credit_card"] as const)("valida e recebe com %s", async (method) => {
  await paymentForm();
  change("Forma de pagamento", method);
  if (method === "pix") {
    change("Código E2E do PIX", "inválido");
    await confirmPayment();
    expect(calls.pay).not.toHaveBeenCalled();
    change("Código E2E do PIX", "E" + "1".repeat(31));
  }
  if (method === "bank_transfer") change("Referência da transferência", "REF-SINTETICA");
  if (method === "debit_card" || method === "credit_card") {
    change("Maquininha", cid(74));
    change("NSU", "123456");
  }
  if (method === "credit_card") {
    change("Modo do crédito", "installment_merchant");
    change("Parcelas", "2");
  }
  if (method === "pix") await click("Confirmar recebimento");
  else await confirmPayment();
  await waitFor(() =>
    expect(calls.pay).toHaveBeenCalledWith(summary.id, expect.objectContaining({ method, amount: "100.00" })),
  );
});
it("sem permissão não consulta vendas", () => {
  mount(<OtherUnitSalesPage />, { ...reception(), permissions: [] });
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(calls.find).not.toHaveBeenCalled();
});
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run: (node: Element, options: object) => Promise<{ violations: unknown[] }>;
};
it.each(["claro", "escuro"])("axe na busca, no resultado e no pagamento no tema %s", async (theme) => {
  document.documentElement.classList.toggle("dark", theme === "escuro");
  await find();
  await screen.findByRole("heading", { name: "Venda 4321" });
  expect(
    (await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } }))
      .violations,
  ).toEqual([]);
  await click("Receber venda 4321");
  await screen.findByLabelText("Valor a receber");
  for (const method of ["cash", "pix", "bank_transfer", "debit_card", "credit_card"]) {
    change("Forma de pagamento", method);
    expect(
      (await axe.run(screen.getByRole("dialog"), { rules: { "color-contrast": { enabled: false } } })).violations,
    ).toEqual([]);
  }
});

it("no PDV, a busca e o saldo ficam parados enquanto há um pagamento em conferência", async () => {
  calls.current.mockResolvedValue({
    session: { id: cid(73), status: "open", dayOver: false, register: { id: cid(76), name: "Caixa sintético" } },
  });
  calls.pay.mockRejectedValue(new TypeError("rede"));
  await find(true);
  await click("Receber venda 4321");
  await screen.findByLabelText("Valor a receber");
  await confirmPayment();
  await screen.findByRole("button", { name: "Repetir o mesmo registro" }, { timeout: 4000 });
  expect(screen.getByRole("button", { name: "Atualizar saldo" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Buscar venda" })).toBeDisabled();
  await click("Corrigir os dados");
  await waitFor(() => expect(screen.getByRole("button", { name: "Atualizar saldo" })).toBeEnabled());
  expect(calls.pay).toHaveBeenCalledTimes(1);
});
