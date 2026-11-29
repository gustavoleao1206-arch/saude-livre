import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { CashPage } from "@/features/cash/session";
import * as cashData from "@/features/cash/data";
import { createCashMock } from "@/mocks/commerce/cash";
import { SaleActions, SaleDetailPage } from "@/features/sales/detail";
import { CancellationForm, PaymentCorrectionForm } from "@/features/sales/requests";
import { CommerceForm, SupplyForm } from "@/features/sales/form-errors";
import { Field } from "@/features/sales/shared";
import * as salesData from "@/features/sales/data";
import { createSalesMock } from "@/mocks/commerce/sales";
import { installBrowserMocks } from "../browser-mocks";
import { reception, reset, confirmed, input, invariants, cid } from "./fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/vendas",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/sales/data", async () => ({
  createSalesData: (await import("@/mocks/commerce/sales")).createSalesMock,
}));
vi.mock("@/features/cash/data", async () => ({
  createCashData: (await import("@/mocks/commerce/cash")).createCashMock,
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
});
afterEach(invariants);
function mount(node: ReactNode, session = reception()) {
  return render(node, { wrapper: ({ children }) => <SessionProvider session={session}>{children}</SessionProvider> });
}
async function confirm(label: string, scope: HTMLElement = document.body) {
  const view = within(scope);
  const check = view.getByLabelText("Conferi os dados e confirmo esta operação");
  if (!(check as HTMLInputElement).checked) await userEvent.click(check);
  await userEvent.click(view.getByRole("button", { name: label }));
}

it("bloqueia ações com a venda antiga durante a recarga após receber", async () => {
  const sale = await confirmed();
  const api = createSalesMock(reception());
  let release!: (sale: C.Sale) => void;
  const reloading = new Promise<C.Sale>((resolve) => {
    release = resolve;
  });
  const get = vi.spyOn(api, "get").mockResolvedValueOnce(sale).mockReturnValueOnce(reloading);
  vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
  mount(<SaleDetailPage id={sale.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Receber" }));
  await screen.findByLabelText("Valor a receber", { exact: true });
  await confirm("Confirmar recebimento", screen.getByRole("dialog"));
  await screen.findByText("Pagamento registrado. O recibo está disponível na seção Pagamentos.");
  expect(get).toHaveBeenCalledTimes(2);
  const cancel = screen.getByRole("button", { name: "Excluir" });
  expect(cancel).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByRole("button", { name: "Receber" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Alterar" })).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByRole("button", { name: "Excluir" })).toHaveAttribute("aria-disabled", "true");
  await userEvent.click(cancel);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  const paid = await createSalesMock(reception()).get(sale.id);
  await act(async () => release(paid));
  await waitFor(() => expect(cancel).toHaveAttribute("aria-disabled", "false"));
  expect(screen.getByRole("heading", { name: /^Recibo / })).toHaveTextContent("R$ 100,00");
  await userEvent.click(cancel);
  expect(screen.getByLabelText(`Devolver do recibo ${paid.payments[0]!.receiptNumber}`)).toBeVisible();
});

it.each(["cash", "pix", "bank_transfer", "credit_card", "debit_card"] as const)(
  "cancelamento montado antes do pagamento envia identificador e forma atuais: %s",
  async (method) => {
    const sale = await confirmed();
    const api = createSalesMock(reception());
    const create = vi.spyOn(api, "createRequest");
    vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
    const view = mount(<CancellationForm sale={sale} onSave={vi.fn()} />);
    const payment: C.SalePaymentCreateRequest =
      method === "cash"
        ? { method, amount: "100", tendered: "100" }
        : method === "pix"
          ? { method, amount: "100", pixE2eId: `E${"8".repeat(31)}` }
          : method === "bank_transfer"
            ? { method, amount: "100", bankReference: "TRANSFERENCIA-SINTETICA" }
            : {
                method,
                amount: "100",
                acquirerId: cid(450),
                cardBrand: "visa",
                nsu: "RELOAD01",
                cardMode: "credit",
                installments: 1,
              };
    const paid = await api.pay(sale.id, payment);
    // Deliberately keep the component mounted: registered amounts have no hidden defaults.
    view.rerender(<CancellationForm sale={paid} onSave={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/Doses a cancelar/), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText(/^Devolver do recibo/), { target: { value: "100,00" } });
    fireEvent.change(screen.getByLabelText("Motivo do cancelamento"), {
      target: { value: "Desistência antes do atendimento" },
    });
    if (method === "pix" || method === "bank_transfer") {
      fireEvent.change(screen.getByLabelText("Chave PIX do pagador"), { target: { value: "sintetico@example.test" } });
    }
    await confirm("Enviar pedido de cancelamento");
    await screen.findByText("Alterações salvas com sucesso.");
    expect(create).toHaveBeenCalledExactlyOnceWith(
      sale.id,
      expect.objectContaining({
        version: paid.version,
        refundPlan: [
          {
            paymentId: paid.payments[0]!.id,
            method: method.endsWith("card") ? "card_reversal" : method,
            amount: "100.00",
          },
        ],
      }),
    );
  },
);

it("mostra aviso geral e impede envio quando a quantidade de pagamentos muda", async () => {
  const sale = await confirmed();
  const api = createSalesMock(reception());
  const paid = await api.pay(sale.id, { method: "cash", amount: "100", tendered: "100" });
  const create = vi.spyOn(api, "createRequest");
  vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
  const view = mount(<CancellationForm sale={paid} onSave={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(/^Devolver do recibo/), { target: { value: "inválido" } });
  view.rerender(<CancellationForm sale={sale} onSave={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(/Doses a cancelar/), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("Motivo do cancelamento"), {
    target: { value: "Venda mudou durante o pedido" },
  });
  await confirm("Enviar pedido de cancelamento");
  expect(await screen.findByRole("alert")).toHaveTextContent("A venda mudou. Feche e abra de novo o pedido.");
  expect(create).not.toHaveBeenCalled();
});

it("reinicia formulário aberto quando a versão da venda muda", async () => {
  const api = createSalesMock(reception());
  const draft = await api.create(input());
  vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
  const save = vi.spyOn(api, "confirm");
  const view = mount(<SaleActions sale={draft} onChange={vi.fn()} />);
  await userEvent.click(screen.getByRole("button", { name: "Confirmar venda" }));
  await userEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  const updated = await api.update(draft.id, { ...input(), version: draft.version });
  view.rerender(<SaleActions sale={updated} onChange={vi.fn()} />);
  expect(screen.getByLabelText("Conferi os dados e confirmo esta operação")).not.toBeChecked();
  await confirm("Confirmar operação", screen.getByRole("dialog"));
  await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith(draft.id, { version: updated.version }));
});

it("erro de versão sem campo na correção aparece no aviso geral", async () => {
  const sale = await confirmed();
  const api = createSalesMock(reception());
  const paid = await api.pay(sale.id, { method: "cash", amount: "100", tendered: "100" });
  const create = vi.spyOn(api, "createRequest");
  vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
  mount(<PaymentCorrectionForm sale={{ ...paid, version: 0 }} payment={paid.payments[0]!} onSave={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Motivo da correção"), { target: { value: "Corrigir lançamento sintético" } });
  await confirm("Pedir correção");
  const error = C.SaleRequestCreateRequestSchema.safeParse({
    kind: "payment_correction",
    version: 0,
    paymentId: paid.payments[0]!.id,
    reason: "Corrigir lançamento sintético",
  });
  expect(error.success).toBe(false);
  expect(await screen.findByRole("alert")).toHaveTextContent(error.error!.issues[0]!.message);
  expect(create).not.toHaveBeenCalled();
});

it.each([SupplyForm, CommerceForm])("resumo cobre caminho aninhado sem campo e some ao corrigir (%#)", async (Form) => {
  const save = vi.fn();
  const schema = z.object({ amount: z.string() }).superRefine((value, ctx) => {
    if (value.amount !== "10")
      ctx.addIssue({ code: "custom", path: ["refundPlan", 0, "paymentId"], message: "Confira o pagamento de origem." });
  });
  mount(
    <Form schema={schema} defaults={{ amount: "0" }} label="Enviar" onSave={save}>
      <Field name="amount" label="Valor" />
    </Form>,
  );
  if (Form === CommerceForm) await confirm("Enviar");
  else await userEvent.click(screen.getByRole("button", { name: "Enviar" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Confira o pagamento de origem.");
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Valor"), { target: { value: "10" } });
  await userEvent.click(screen.getByRole("button", { name: "Enviar" }));
  await screen.findByText("Alterações salvas com sucesso.");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(save).toHaveBeenCalledExactlyOnceWith({ amount: "10" });
});

it("caixa mostra erro de contrato em unidade sem campo visível", async () => {
  const session = reception();
  const cash = createCashMock(session);
  const options = await cash.options({ unitId: session.activeUnitId! });
  vi.spyOn(cash, "current").mockResolvedValue({ session: null });
  vi.spyOn(cash, "options").mockResolvedValue(options);
  const open = vi.spyOn(cash, "open");
  vi.spyOn(cashData, "createCashData").mockReturnValue(cash);
  mount(<CashPage />, { ...session, activeUnitId: "unidade-desatualizada" });
  await userEvent.selectOptions(await screen.findByLabelText("Caixa da unidade"), cid(102));
  await confirm("Confirmar abertura");
  const parsed = C.CashSessionOpenRequestSchema.safeParse({
    unitId: "unidade-desatualizada",
    registerId: cid(102),
    countedAmount: "0.00",
  });
  expect(parsed.success).toBe(false);
  expect(await screen.findByRole("alert")).toHaveTextContent(parsed.error!.issues[0]!.message);
  expect(open).not.toHaveBeenCalled();
});

vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
}));
