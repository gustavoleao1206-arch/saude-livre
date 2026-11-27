import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { getCommerceStore } from "@/mocks/commerce/store";
import { createSalesMock } from "@/mocks/commerce/sales";
import * as salesData from "@/features/sales/data";
import * as cashData from "@/features/cash/data";
import * as financeData from "@/features/finance/data";
import { SalesListPage } from "@/features/sales/list";
import { SaleFormPage } from "@/features/sales/form";
import { SaleDetailPage, RequestDetails } from "@/features/sales/detail";
import { ApprovalsPage } from "@/features/sales/approvals";
import { PricesPage } from "@/features/sales/prices";
import { CashPage } from "@/features/cash/session";
import { AccountsPage } from "@/features/finance/accounts";
import { OpeningsPage } from "@/features/finance/openings";
import { FinanceSettingsPage } from "@/features/finance/settings";
import { AcquirersPage } from "@/features/finance/acquirers";
import { CategoriesPage } from "@/features/finance/categories";
import { ExchangeForm, CancellationForm } from "@/features/sales/requests";
import { PaymentForm } from "@/features/sales/payment";
import { SupplyForm, Field, formatMoney } from "@/features/sales/shared";
import { Receipt } from "@/features/sales/receipt";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
import { admin, reception, manager, reset, invariants, cid, payer, confirmed } from "./fixtures";
vi.mock("next/navigation", () => ({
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
function mount(node: ReactNode, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
const pages: [string, () => ReactNode][] = [
  ["Vendas", () => <SalesListPage />],
  ["Nova venda", () => <SaleFormPage />],
  ["Editar", () => <SaleFormPage id={cid(700)} />],
  ["Detalhe", () => <SaleDetailPage id={cid(702)} />],
  ["Caixa", () => <CashPage />],
  ["Aprovações", () => <ApprovalsPage />],
  ["Preços", () => <PricesPage />],
  ["Contas", () => <AccountsPage />],
  ["Saldo", () => <OpeningsPage />],
  ["Unidade", () => <FinanceSettingsPage />],
  ["Adquirentes", () => <AcquirersPage />],
  ["Categorias", () => <CategoriesPage />],
];
it.each(pages)("%s com permissão monta conteúdo sem erros", async (_name, page) => {
  mount(page());
  await waitFor(() => expect(screen.queryAllByText(/Carregando (dados|registros)…/)).toHaveLength(0));
  expect(screen.queryByText("Você não tem acesso a esta área")).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getAllByRole("navigation").length).toBeGreaterThan(0);
});
it.each(pages)("%s sem permissão não monta dados nem botões", (_name, page) => {
  const factories = [
    vi.spyOn(salesData, "createSalesData"),
    vi.spyOn(cashData, "createCashData"),
    vi.spyOn(financeData, "createFinanceData"),
  ];
  mount(page(), getMockSession("aplicador"));
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  factories.forEach((f) => expect(f).not.toHaveBeenCalled());
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
it("Caixa vê pessoas; financeiro tem permissões de rede e gerente aprova", () => {
  expect(getMockSession("caixa").permissions).toContain("patients.read");
  expect(getMockSession("caixa").permissions).not.toContain("patients.write");
  expect(getMockSession("financeiro").networkPermissions).toEqual(
    expect.arrayContaining(["finance.read", "finance.write", "finance.approve", "finance.settings.manage"]),
  );
  expect(getMockSession("financeiro").permissions).not.toContain("sales.read");
  expect(manager().permissions).toContain("sales.approve");
});
it("contagem cega exclui esperado de texto, inputs e atributos enquanto aberta", async () => {
  const { container } = mount(<CashPage />, reception());
  await screen.findByRole("button", { name: "Fechar caixa" });
  const db = getCommerceStore(admin());
  expect(db.accounts.find((a) => a.id === cid(100))!.balance).toBe("300.00");
  const forbidden = ["300.00", "300,00", "R$ 300", "250,00", "closingExpected", "openingExpected"];
  const check = () => {
    for (const value of forbidden) {
      expect(container.textContent).not.toContain(value);
      for (const el of document.querySelectorAll("*")) {
        for (const attr of el.attributes) expect(attr.value).not.toContain(value);
        if (el instanceof HTMLInputElement) expect(el.value).not.toContain(value);
      }
    }
  };
  check();
  await userEvent.click(screen.getByRole("button", { name: "Fechar caixa" }));
  check();
  fireEvent.change(screen.getByLabelText("Dinheiro contado após a sangria final", { exact: true }), {
    target: { value: "290,00" },
  });
  await userEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(screen.getByRole("button", { name: "Enviar contagem" }));
  await screen.findByText("Contagem enviada: aguardando conferência.");
  invariants();
});
it("aprovação de correção mostra forma, valor, referência, maquininha, parcelas, autor e motivo", () => {
  const db = getCommerceStore(admin()),
    sale = db.sales.find((s) => s.id === cid(704))!,
    r = {
      ...db.sales[1]!.requests[0]!,
      kind: "payment_correction" as const,
      payment: {
        ...sale.payments[0]!,
        method: "credit_card" as const,
        acquirerName: "Adquirente verificável",
        cardBrand: "visa" as const,
        cardMode: "installment_merchant" as const,
        nsu: "NSU4321",
        installments: 3,
      },
      reason: "Pagamento errado no balcão",
    };
  mount(<RequestDetails request={r} />);
  for (const text of [
    r.payerName,
    "Adquirente verificável",
    "NSU4321",
    "Parcelado pela clínica",
    "Pagamento errado no balcão",
  ])
    expect(screen.getByText(new RegExp(text))).toBeVisible();
  expect(screen.getAllByText(new RegExp(r.requested.name)).length).toBeGreaterThan(0);
  expect(screen.getByText(/Parcelas: 3/)).toBeVisible();
  expect(screen.getByText(/Bruto:/)).toHaveTextContent("R$ 100,00");
});
it("aprovação de cancelamento mostra item, beneficiário, doses, novo total e plano", () => {
  const r = {
    ...getCommerceStore(admin()).sales[1]!.requests[0]!,
    kind: "cancellation" as const,
    items: [
      {
        itemId: cid(712),
        itemName: "Vacina a cancelar",
        beneficiaryName: "Beneficiário sintético",
        quantity: 2,
        amount: "43.21",
      },
    ],
    newTotal: "56.79",
    refundPlan: [
      {
        paymentId: cid(732),
        paymentMethod: "cash" as const,
        method: "cash" as const,
        amount: "43.21",
        receivedById: null,
      },
    ],
    refundTotal: "43.21",
    hasPixKey: false,
    customerKind: "person" as const,
    invoice: [],
    reason: "Cliente pediu cancelamento",
  };
  mount(<RequestDetails request={r} />);
  const items = screen.getByRole("table", { name: "Itens e doses a cancelar" });
  expect(items).toHaveTextContent("Vacina a cancelar");
  expect(items).toHaveTextContent("Beneficiário sintético");
  expect(within(items).getByRole("cell", { name: "2" })).toBeVisible();
  expect(screen.getByText(/Novo total da venda:/)).toHaveTextContent("R$ 56,79");
  expect(screen.getByRole("table", { name: "Plano de devolução" })).toHaveTextContent("Dinheiro do caixa");
  expect(screen.getByText(/Devolução total:/)).toHaveTextContent("R$ 43,21");
});
it("pedido próprio só permite retirar", async () => {
  const s = manager(),
    api = createSalesMock(s);
  const r = await confirmed(s, { saleDiscount: { kind: "percent", value: "20" } });
  mount(<ApprovalsPage />, s);
  await waitFor(() => expect(screen.queryAllByText(/Carregando (dados|registros)…/)).toHaveLength(0));
  await userEvent.click(screen.getByLabelText("Aguardando minha aprovação"));
  await screen.findByText("Você pediu: outra pessoa deve decidir.");
  const card = screen.getByText("Você pediu: outra pessoa deve decidir.").closest("article")!;
  expect(within(card).queryByRole("button", { name: "Aprovar pedido" })).not.toBeInTheDocument();
  await userEvent.click(within(card).getByRole("button", { name: "Retirar meu pedido" }));
  const dialog = screen.getByRole("dialog");
  await userEvent.click(within(dialog).getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(within(dialog).getByRole("button", { name: "Confirmar decisão" }));
  await screen.findByText("Decisão registrada com sucesso.");
  expect((await api.get(r.id)).status).toBe("draft");
});
it("conflito de versão só permite rejeitar o pedido", async () => {
  const api = createSalesMock(admin());
  vi.spyOn(salesData, "createSalesData").mockImplementation(() => ({
    ...api,
    approveRequest: async () => {
      throw new ProblemError(problemFromCode("resource.version_conflict", { detail: "Versão alterada no servidor" }));
    },
  }));
  mount(<ApprovalsPage />);
  await screen.findByRole("button", { name: "Aprovar pedido" });
  await userEvent.click(screen.getByRole("button", { name: "Aprovar pedido" }));
  const d = screen.getByRole("dialog");
  await userEvent.click(within(d).getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(within(d).getByRole("button", { name: "Confirmar decisão" }));
  await screen.findAllByText(/A venda mudou depois do pedido/);
  expect(screen.queryByRole("button", { name: "Aprovar pedido" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Rejeitar pedido" })).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
it("serviço salva rascunho e confirma dentro da alçada, sem CPF no DOM", async () => {
  mount(<SaleFormPage />, reception());
  const user = userEvent.setup();
  await screen.findByLabelText("Tipo do item", { exact: true });
  await user.type(screen.getByLabelText("Buscar pagador por nome", { exact: true }), payer().fullName);
  await screen.findByText("1 resultados encontrados.");
  await user.click(screen.getByRole("combobox", { name: "Pagador" }));
  await user.click(screen.getByRole("option", { name: payer().fullName }));
  await user.selectOptions(screen.getByLabelText("Tipo do item", { exact: true }), "service");
  await user.selectOptions(screen.getByLabelText("Vacina ou serviço", { exact: true }), cid(500));
  await user.click(screen.getByRole("button", { name: "Salvar rascunho" }));
  await screen.findByText("Rascunho salvo. Confira os valores antes de confirmar a venda.");
  await user.click(screen.getByRole("button", { name: "Confirmar venda" }));
  const d = screen.getByRole("dialog");
  await user.click(within(d).getByLabelText("Conferi os dados e confirmo esta operação"));
  await user.click(within(d).getByRole("button", { name: "Confirmar operação" }));
  await screen.findByRole("link", { name: "Abrir detalhes da venda" });
  expect(getCommerceStore(admin()).sales.at(-1)!.status).toBe("confirmed");
  expect(document.body.innerHTML).not.toContain(payer().cpf!);
  invariants();
});
it("recebimento exige confirmação e aceita dinheiro com troco", async () => {
  const r = await confirmed(),
    onSave = vi.fn();
  mount(<PaymentForm sale={r} onSave={onSave} />, reception());
  await screen.findByLabelText("Valor entregue pelo cliente", { exact: true });
  fireEvent.change(screen.getByLabelText("Valor entregue pelo cliente", { exact: true }), {
    target: { value: "120,01" },
  });
  expect(screen.getByText("Troco: R$ 20,01")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Confirmar recebimento" }));
  expect(onSave).not.toHaveBeenCalled();
  await userEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(screen.getByRole("button", { name: "Confirmar recebimento" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ paidTotal: "100.00" })));
  invariants();
});
it("sem sessão oferece Abrir caixa", async () => {
  const r = await confirmed();
  mount(<PaymentForm sale={r} onSave={vi.fn()} />);
  expect(await screen.findByRole("link", { name: "Abrir caixa" })).toHaveAttribute("href", "/vendas/caixa");
  expect(screen.queryByLabelText("Valor a receber")).not.toBeInTheDocument();
});
it.each([
  ["sale.payment_exceeds_balance", "amount"],
  ["cash.expense_over_limit", "amount"],
  ["finance.name_duplicate", "name"],
] as const)("erro %s mostra detail, associa campo e leva foco", async (code, field) => {
  const detail = `Detalhe específico de ${code}`;
  mount(
    <SupplyForm
      schema={z.object({ amount: z.string(), name: z.string() })}
      defaults={{ amount: "1,00", name: "Nome sintético" }}
      onSave={async () => {
        throw new ProblemError(problemFromCode(code, { detail, errors: [{ path: field, message: detail }] }));
      }}
    >
      <Field name="amount" label="Valor" />
      <Field name="name" label="Nome" />
    </SupplyForm>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  const input = screen.getByLabelText(field === "amount" ? "Valor" : "Nome", { exact: true });
  await waitFor(() => expect(input).toHaveAttribute("aria-invalid", "true"));
  expect(input).toHaveFocus();
  expect(screen.getAllByText(detail).length).toBeGreaterThan(0);
  expect(input).toHaveAttribute("aria-describedby");
});
it("recibo tem 2ª via e aviso obrigatório", async () => {
  const api = createSalesMock(reception()),
    r = await api.get(cid(704));
  await api.printPaymentReceipt(r.id, r.payments[0]!.id);
  const receipt = await api.printPaymentReceipt(r.id, r.payments[0]!.id);
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  mount(<Receipt receipt={receipt} onClose={vi.fn()} />);
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText(/2ª via/)).toBeVisible();
  expect(within(dialog).getByText(C.RECEIPT_NOTICE)).toBeVisible();
  await userEvent.click(within(dialog).getByRole("button", { name: "Imprimir" }));
  expect(print).toHaveBeenCalledOnce();
  expect(document.body).toHaveClass("commerce-printing");
  expect(document.querySelector(".commerce-receipt")?.textContent).toContain(formatMoney(receipt.amount));
});
it("auditor consulta preços sem ações de escrita ou alçadas", async () => {
  mount(<PricesPage />, getMockSession("auditor"));
  await screen.findByRole("table", { name: "Tabela vigente da unidade" });
  expect(screen.queryByRole("button", { name: "Novo preço" })).not.toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: "Alçadas" })).not.toBeInTheDocument();
});
it("avisa pagador incompleto sem renderizar seus identificadores", async () => {
  mount(<SaleFormPage />, reception());
  await screen.findByLabelText("Buscar pagador por nome");
  fireEvent.change(screen.getByLabelText("Buscar pagador por nome"), { target: { value: "Davi Família" } });
  await screen.findByText("1 resultados encontrados.");
  await userEvent.click(screen.getByRole("combobox", { name: "Pagador" }));
  await userEvent.click(screen.getByRole("option", { name: "Davi Família Exemplo" }));
  await screen.findByText("Pagador sem CPF no cadastro");
  expect(screen.queryByRole("link", { name: "Completar cadastro" })).not.toBeInTheDocument();
});
it("preço alterado mostra antes/depois e pede salvar e confirmar novamente", async () => {
  const api = createSalesMock(admin()),
    sale = await api.get(cid(700));
  await api.createPrice({ itemKind: "vaccine", itemId: sale.items[0]!.itemId, unitId: null, price: "120.01" });
  mount(<SaleFormPage id={sale.id} />);
  await screen.findByText(/preço salvo R\$ 100,00 → vigente R\$ 120,01/);
  await userEvent.click(screen.getByRole("button", { name: "Confirmar venda" }));
  const d = screen.getByRole("dialog");
  await userEvent.click(within(d).getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(within(d).getByRole("button", { name: "Confirmar operação" }));
  await screen.findByText(/A tabela mudou. Os preços atuais foram recarregados/);
  expect((await api.get(sale.id)).status).toBe("draft");
  await userEvent.click(screen.getByRole("button", { name: "Gravar o rascunho de novo" }));
  await screen.findByText("Rascunho salvo. Confira os valores antes de confirmar a venda.");
  expect((await api.get(sale.id)).items[0]!.listPrice).toBe("120.01");
});
it("editor não vê decidir mesmo quando consulta todos os pedidos", async () => {
  const s = admin(),
    db = getCommerceStore(s);
  db.sales[1]!.authorIds.push(s.user.id);
  mount(<ApprovalsPage />, s);
  await waitFor(() => expect(screen.queryAllByText(/Carregando (dados|registros)…/)).toHaveLength(0));
  await userEvent.click(screen.getByLabelText("Aguardando minha aprovação"));
  await screen.findByText("Você participou da venda. Outra pessoa deve decidir.");
  expect(screen.queryByRole("button", { name: "Aprovar pedido" })).not.toBeInTheDocument();
});
it("alçadas são acessíveis pelas setas e painel tem nome", async () => {
  mount(<PricesPage />);
  await screen.findByRole("table", { name: "Tabela vigente da unidade" });
  const tab = screen.getByRole("tab", { name: "Preços" });
  tab.focus();
  await userEvent.keyboard("{ArrowRight}{ArrowRight}");
  expect(screen.getByRole("tab", { name: "Alçadas" })).toHaveFocus();
  expect(screen.getByRole("tabpanel", { name: "Alçadas" })).toBeVisible();
  await screen.findByLabelText("Administrador · rede (%)");
});
it("conta de caixa é criada com confirmação e saldo zero", async () => {
  mount(<AccountsPage />);
  await screen.findByRole("button", { name: "Nova conta" });
  await userEvent.click(screen.getByRole("button", { name: "Nova conta" }));
  const d = screen.getByRole("dialog");
  fireEvent.change(within(d).getByLabelText("Nome da conta"), { target: { value: "Caixa de teste UI" } });
  await userEvent.click(within(d).getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(within(d).getByRole("button", { name: "Salvar conta" }));
  await screen.findByText("Conta financeira salva.");
  expect(getCommerceStore(admin()).accounts.find((a) => a.name === "Caixa de teste UI")).toMatchObject({
    kind: "cash_register",
    balance: "0.00",
  });
  invariants();
});

it("troca que exige devolução oferece pedido de cancelamento", async () => {
  const api = createSalesMock(reception()),
    r = await confirmed(),
    sale = await api.pay(r.id, { method: "cash", amount: "100", tendered: "100" }),
    cancel = vi.fn();
  mount(<ExchangeForm sale={sale} onSave={vi.fn()} onRequestCancellation={cancel} />, reception());
  await screen.findByLabelText("Tipo do item");
  fireEvent.change(screen.getByLabelText("Retirar doses de Taxa domiciliar sintética"), { target: { value: "2" } });
  await userEvent.selectOptions(screen.getByLabelText("Tipo do item"), "service");
  await userEvent.selectOptions(screen.getByLabelText("Vacina ou serviço"), cid(500));
  fireEvent.change(screen.getByLabelText("Motivo da troca"), { target: { value: "Trocar por uma unidade" } });
  await userEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(screen.getByRole("button", { name: "Confirmar troca" }));
  await userEvent.click(await screen.findByRole("button", { name: "Pedir cancelamento com devolução" }));
  expect(cancel).toHaveBeenCalledOnce();
  expect((await api.get(r.id)).total).toBe("100.00");
  invariants();
});
it("cancelamento sem doses selecionadas mostra erro junto aos itens", async () => {
  const sale = await confirmed();
  mount(<CancellationForm sale={sale} onSave={vi.fn()} />, reception());
  fireEvent.change(screen.getByLabelText("Motivo do cancelamento"), { target: { value: "Cliente desistiu" } });
  await userEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(screen.getByRole("button", { name: "Enviar pedido de cancelamento" }));
  expect(await screen.findByText("Selecione o que será cancelado")).toHaveFocus();
});

vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
}));
