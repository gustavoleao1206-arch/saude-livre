import { selectRecordAction } from "../components/record-action-test-utils";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { getCommerceStore } from "@/mocks/commerce/store";
import { createCashMock } from "@/mocks/commerce/cash";
import { createFinanceMock } from "@/mocks/commerce/finance";
import * as cashData from "@/features/cash/data";
import * as financeData from "@/features/finance/data";
import { CashPage } from "@/features/cash/session";
import { CashReview } from "@/features/cash/review";
import { CashReversals } from "@/features/cash/reversals";
import { TitlesPage, TitleDetailPage } from "@/features/finance/titles";
import { RecurringPage, RecurringDetailPage } from "@/features/finance/recurring";
import { FinanceDashboardPage } from "@/features/finance/dashboard";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
import { admin, reception, manager, reset, cid } from "./fixtures";
vi.mock("@/features/cash/data", async () => ({ createCashData: vi.fn((s: C.SessionContext) => createCashMock(s)) }));
vi.mock("@/features/finance/data", async () => ({
  createFinanceData: vi.fn((s: C.SessionContext) => createFinanceMock(s)),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/financeiro",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.clearAllMocks();
  reset();
  vi.mocked(cashData.createCashData).mockImplementation(createCashMock);
  vi.mocked(financeData.createFinanceData).mockImplementation(createFinanceMock);
});
const db = () => getCommerceStore(admin());
const fin = () => getMockSession("financeiro");
const unitId = () => admin().activeUnitId!;
const category = (direction: "income" | "expense") =>
  db().categories.find((c) => (direction === "income" ? c.systemKey === "other_income" : c.direction === "expense"))!;
function mount(node: ReactNode, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function confirm(label: string) {
  const d = within(screen.getByRole("dialog"));
  const check = d.getByLabelText("Conferi os dados e confirmo esta operação");
  if (!(check as HTMLInputElement).checked) await userEvent.click(check);
  await userEvent.click(d.getByRole("button", { name: label }));
}
async function disappeared() {
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
}
const income = () => ({
  amount: "10",
  categoryId: category("income").id,
  description: "Receita de teste",
  documentNumber: "TESTE-01",
});
const bill = () => ({
  unitId: unitId(),
  counterparty: { kind: "other" as const, name: "Contraparte sintética" },
  categoryId: category("expense").id,
  description: "Mensalidade sintética",
  amount: "10",
  accountId: cid(200),
  settledOn: "2026-11-14",
  firstDueOn: "2026-12-01",
});
async function request(target: C.CashReversalTarget) {
  const api = createCashMock(reception());
  const r =
    target === "income"
      ? await api.income(cid(600), income())
      : target === "expense"
        ? await api.expense(cid(600), {
            ...income(),
            categoryId: category("expense").id,
            description: "Despesa de teste",
          })
        : await api.withdraw(cid(600), { amount: "10", note: "Sangria de teste" });
  const targetId =
    target === "expense"
      ? r.expenses.at(-1)!.id
      : target === "income"
        ? r.incomes.at(-1)!.id
        : r.withdrawals.at(-1)!.id;
  const updated = await api.requestReversal(r.id, { target, targetId, reason: "Valor incorreto" });
  return updated.reversalRequests.at(-1)!;
}
async function model(status: "draft" | "pending_approval" | "active" = "draft", firstDueOn = bill().firstDueOn) {
  const f = createFinanceMock(fin());
  let r = await f.createRecurringPayable({ ...bill(), firstDueOn });
  if (status !== "draft") r = await f.submitRecurringPayable(r.id, { version: r.version });
  if (status === "active") r = await createFinanceMock(admin()).approveRecurringPayable(r.id, { version: r.version });
  return r;
}
it("receita extra mostra limite e grupo, valida campo e registra sem mostrar duplicidade ao operador", async () => {
  category("income").parentName = "Outras entradas";
  mount(<CashPage />, reception());
  await userEvent.click(await screen.findByRole("button", { name: "Receita extra" }));
  expect(screen.getByText(/Limite por lançamento: R\$ 500,00/)).toBeVisible();
  expect(screen.getByRole("option", { name: /Outras entradas/ })).toBeInTheDocument();
  change("Valor da receita extra", "500,01");
  change("Categoria", category("income").id);
  change("Descrição da receita extra", "Receita de teste");
  change("Número do comprovante", "TESTE-01");
  await confirm("Confirmar receita extra");
  expect(screen.getByLabelText("Valor da receita extra")).toHaveAttribute("aria-invalid", "true");
  change("Valor da receita extra", "10,00");
  await confirm("Confirmar receita extra");
  await disappeared();
  expect(await screen.findByText("Receita de teste")).toBeVisible();
  expect(screen.queryByText("Outro lançamento usa este comprovante")).not.toBeInTheDocument();
});
it("sem categorias de receita extra orienta o operador", async () => {
  // "Venda de imobilizado" também serve ao caixa (ADR-0058).
  db().categories = db().categories.filter((c) => !["other_income", "fixed_asset_sales"].includes(c.systemKey ?? ""));
  mount(<CashPage />, reception());
  await userEvent.click(await screen.findByRole("button", { name: "Receita extra" }));
  expect(screen.getByText("Nenhuma categoria de receita extra cadastrada. Peça ao Financeiro.")).toBeVisible();
});
it.each(["expense", "income", "withdrawal"] as const)(
  "operador pede estorno de %s, vê bloqueio e retira",
  async (target) => {
    const api = createCashMock(reception());
    if (target === "income") await api.income(cid(600), income());
    else if (target === "expense") await api.expense(cid(600), { ...income(), categoryId: category("expense").id });
    else await api.withdraw(cid(600), { amount: "10", note: "Sangria de teste" });
    mount(<CashPage />, reception());
    const row = (await screen.findByText(target === "withdrawal" ? "Sangria de teste" : "Receita de teste")).closest(
      "article",
    )!;
    await selectRecordAction("Excluir", row);
    expect(screen.getByRole("button", { name: "Confirmar exclusão" })).toBeDisabled();
    change("Motivo", "Valor incorreto");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
    await disappeared();
    expect(screen.getByRole("button", { name: "Fechar caixa" })).toBeDisabled();
    expect(screen.getByText(/Há pedido de estorno aguardando decisão/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Retirar pedido" }));
    await confirm("Confirmar pedido");
    await disappeared();
    expect(screen.getByRole("button", { name: "Fechar caixa" })).toBeEnabled();
  },
);
it.each([true, false])("operador vê estado decidido, aprovado=%s", async (approved) => {
  const q = await request("income");
  await createCashMock(manager())[approved ? "approveReversal" : "rejectReversal"](q.id, {
    note: approved ? null : "Comprovante correto",
  });
  mount(<CashPage />, reception());
  expect(
    await screen.findByText(approved ? /R\$ 10,00 · Estornada/ : /Estorno recusado: Comprovante correto/),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Retirar pedido" })).not.toBeInTheDocument();
});
it("retira suprimento com confirmação", async () => {
  await createCashMock(reception()).supply(cid(600), { amount: "10", note: "Troco" });
  mount(<CashPage />, reception());
  await selectRecordAction("Excluir", /^Ações: Suprimento/);
  expect(screen.getByText(/Nenhum dinheiro saiu do cofre/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  await disappeared();
  expect(screen.getByText(/R\$ 10,00 · Cancelada/)).toBeVisible();
});
it("fechamento trata cash.reversal_pending vindo da API", async () => {
  const api = createCashMock(reception());
  vi.spyOn(api, "submit").mockRejectedValue(new ProblemError(problemFromCode("cash.reversal_pending")));
  vi.mocked(cashData.createCashData).mockReturnValue(api);
  mount(<CashPage />, reception());
  await userEvent.click(await screen.findByRole("button", { name: "Fechar caixa" }));
  change("Dinheiro contado após a sangria final", "10,00");
  await confirm("Enviar contagem");
  expect(await screen.findByText(C.problemCodeInfo("cash.reversal_pending").message)).toBeVisible();
});
it.each(["expense", "income", "withdrawal"] as const)(
  "conferência aprova %s com nota opcional e informa o efeito",
  async (target) => {
    await request(target);
    mount(<CashReversals />, manager());
    expect(await screen.findByText("Pendentes: 1")).toBeVisible();
    await userEvent.click(await screen.findByRole("button", { name: "Aprovar estorno" }));
    expect(
      screen.getByText(
        {
          expense: "O valor volta ao caixa da sessão",
          income: "O valor sai do caixa da sessão",
          withdrawal: "O dinheiro volta do trânsito para o caixa",
        }[target],
      ),
    ).toBeVisible();
    await confirm("Confirmar decisão");
    await disappeared();
    expect(await screen.findByText("Pendentes: 0")).toBeVisible();
  },
);
it("recusa exige nota; filtro consulta decididos e próprio pedido não tem ações", async () => {
  const q = await request("income");
  const api = createCashMock(manager());
  vi.mocked(cashData.createCashData).mockReturnValue(api);
  const view = mount(<CashReversals />, manager());
  await userEvent.click(await screen.findByRole("button", { name: "Recusar estorno" }));
  await confirm("Confirmar decisão");
  expect(screen.getByLabelText("Motivo da recusa")).toHaveAttribute("aria-invalid", "true");
  change("Motivo da recusa", "Comprovante correto");
  await confirm("Confirmar decisão");
  await disappeared();
  change("Situação do estorno", "rejected");
  expect(await screen.findByText("Nota: Comprovante correto")).toBeVisible();
  view.unmount();
  vi.spyOn(api, "reversals").mockResolvedValue({
    items: [{ ...q, operator: { userId: manager().user.id, name: manager().user.name } }],
    nextCursor: null,
  });
  mount(<CashReversals />, manager());
  await screen.findByText("Motivo: Valor incorreto");
  expect(screen.queryByRole("button", { name: "Aprovar estorno" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Recusar estorno" })).not.toBeInTheDocument();
});
it("relatório traz receitas, duplicidade, estorno; fechamento forçado avisa pedido pendente", async () => {
  const q = await request("income");
  const view = mount(<CashReview />, manager());
  await userEvent.click((await screen.findAllByRole("button", { name: /Conferir sessão de/ }))[0]!);
  expect(await within(screen.getByRole("dialog")).findByText(/Há pedido de estorno aguardando decisão/)).toBeVisible();
  expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Fechar à força" })).toBeDisabled();
  view.unmount();
  await createCashMock(manager()).approveReversal(q.id, {});
  const api = createCashMock(reception());
  const r = await api.income(cid(600), income());
  await api.submit(r.id, { version: r.version, countedAmount: "0" });
  mount(<CashReview />, manager());
  await userEvent.click((await screen.findAllByRole("button", { name: /Conferir sessão de/ }))[0]!);
  expect(await screen.findByRole("heading", { name: "Receitas extras" })).toBeVisible();
  expect(screen.getAllByText("Outro lançamento usa este comprovante")).toHaveLength(2);
  expect(screen.getByRole("heading", { name: "Pedidos de estorno" })).toBeVisible();
});
it.each(["receivable", "payable"] as const)(
  "lança %s em um passo, sem categoria de venda na receita",
  async (direction) => {
    mount(<TitlesPage direction={direction} />, fin());
    await userEvent.click(
      await screen.findByRole("button", {
        name: direction === "receivable" ? "Receita recebida" : "Despesa já paga",
      }),
    );
    const d = within(screen.getByRole("dialog"));
    await d.findByLabelText("Categoria");
    if (direction === "receivable")
      for (const c of db().categories.filter((c) => C.SALE_INCOME_CATEGORY_KEYS.some((k) => k === c.systemKey)))
        expect(d.queryByRole("option", { name: c.name })).not.toBeInTheDocument();
    change("Nome da contraparte", "Contraparte sintética");
    change("Categoria", category(direction === "receivable" ? "income" : "expense").id);
    change("Descrição", "Lançamento sintético");
    change("Valor", "10,00");
    change(direction === "receivable" ? "Conta que recebeu" : "Conta de onde saiu", cid(200));
    change(direction === "receivable" ? "Data do recebimento" : "Data do pagamento", "2026-11-14");
    await confirm(direction === "receivable" ? "Registrar receita recebida" : "Registrar despesa já paga");
    await disappeared();
    expect(await screen.findByRole("link", { name: "Lançamento sintético" })).toBeVisible();
    if (direction === "payable") expect(screen.getByText("Conferência posterior pendente")).toBeVisible();
  },
);
it("conferência posterior esconde autor, outro confere e filtro encontra título baixado", async () => {
  const t = await createFinanceMock(fin()).createPaidTitle(bill());
  const view = mount(<TitleDetailPage id={t.id} />, fin());
  await screen.findByText("Conferência posterior pendente");
  expect(screen.queryByRole("button", { name: "Conferir" })).not.toBeInTheDocument();
  view.unmount();
  const api = createFinanceMock(admin());
  const detail = vi.spyOn(api, "title");
  const titles = vi.spyOn(api, "titles");
  vi.mocked(financeData.createFinanceData).mockReturnValue(api);
  const list = mount(<TitlesPage direction="payable" />, admin());
  await waitFor(() => expect(titles).toHaveBeenCalledTimes(1));
  expect(detail).not.toHaveBeenCalled();
  await userEvent.click(await screen.findByLabelText("Conferência pendente"));
  expect(await screen.findByRole("link", { name: "Mensalidade sintética" })).toBeVisible();
  expect(screen.getByText("Conferência posterior pendente")).toBeVisible();
  expect(titles).toHaveBeenCalledTimes(2);
  expect(titles).toHaveBeenLastCalledWith(
    expect.objectContaining({ direction: "payable", postReviewPending: "true", openOnly: undefined }),
  );
  expect(detail).not.toHaveBeenCalled();
  list.unmount();
  mount(<TitleDetailPage id={t.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Conferir" }));
  await confirm("Confirmar");
  await disappeared();
  expect(await screen.findByText(/Conferido por/)).toBeVisible();
  expect(screen.queryByText("Conferência posterior pendente")).not.toBeInTheDocument();
});
it.each(["normal", "pendente", "recorrente"] as const)(
  "lista %s consulta uma página por vez sem ler detalhes, inclusive ao filtrar",
  async (mode) => {
    const r = await model("active", "2026-11-14");
    const paid = await createFinanceMock(fin()).createPaidTitle({ ...bill(), settledOn: "2026-11-12" });
    const reviewed = await createFinanceMock(fin()).createPaidTitle({
      ...bill(),
      description: "Despesa conferida",
      settledOn: "2026-11-13",
    });
    await createFinanceMock(admin()).postReviewTitle(reviewed.id, { version: reviewed.version });
    await createFinanceMock(fin()).createPaidTitle({ ...bill(), description: "Outra despesa pendente" });
    const api = createFinanceMock(admin());
    const load = api.titles;
    const titles = vi.spyOn(api, "titles").mockImplementation((q) => load({ ...q, limit: 1 }));
    const detail = vi.spyOn(api, "title");
    vi.mocked(financeData.createFinanceData).mockReturnValue(api);
    mount(
      <TitlesPage
        direction="payable"
        pendingReview={mode === "pendente"}
        recurringId={mode === "recorrente" ? r.id : undefined}
      />,
    );
    await screen.findByRole("table", { name: "Títulos financeiros" });
    await waitFor(() => expect(screen.getAllByRole("row")).toHaveLength(2));
    expect(titles).toHaveBeenCalledTimes(1);
    expect(titles).toHaveBeenLastCalledWith(
      expect.objectContaining({
        direction: "payable",
        postReviewPending: mode === "pendente" ? "true" : undefined,
        recurringPayableId: mode === "recorrente" ? r.id : undefined,
        cursor: undefined,
      }),
    );
    expect(detail).not.toHaveBeenCalled();
    if (mode === "recorrente") {
      expect(screen.getByRole("link", { name: "Despesa fixa" })).toHaveAttribute(
        "href",
        `/financeiro/despesas-fixas/${r.id}`,
      );
    } else {
      if (mode === "normal") {
        change("Vencimento de", "2026-11-12");
        await userEvent.click(screen.getByLabelText("Só em aberto"));
        await screen.findByRole("link", { name: paid.description });
      }
      expect(screen.getByText("Conferência posterior pendente")).toBeVisible();
    }
    const beforeMore = titles.mock.calls.length;
    const page = await titles.mock.results.at(-1)!.value;
    await userEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
    await waitFor(() => expect(screen.getAllByRole("row")).toHaveLength(3));
    expect(titles).toHaveBeenCalledTimes(beforeMore + 1);
    expect(titles).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: page.nextCursor }));
    if (mode === "normal") expect(screen.getByText(/Conferido por/)).toBeVisible();
    const calls = titles.mock.calls.length;
    change("Unidade", unitId());
    await waitFor(() => expect(screen.getAllByRole("row")).toHaveLength(2));
    expect(titles).toHaveBeenCalledTimes(calls + 1);
    expect(titles).toHaveBeenLastCalledWith(expect.objectContaining({ unitId: unitId(), cursor: undefined }));
    expect(detail).not.toHaveBeenCalled();
  },
);
it("despesa fixa lista, filtros e criação em rascunho", async () => {
  mount(<RecurringPage />, fin());
  await userEvent.click(await screen.findByRole("button", { name: "Nova despesa fixa" }));
  await screen.findByLabelText("Categoria de despesa");
  change("Nome da contraparte", "Contraparte sintética");
  change("Categoria de despesa", category("expense").id);
  change("Descrição", "Modelo sintético");
  change("Valor", "10,00");
  change("Primeiro vencimento", "2026-12-01");
  change("Último vencimento (opcional)", "2026-11-01");
  await confirm("Criar rascunho");
  expect(screen.getByLabelText("Último vencimento (opcional)")).toHaveAttribute("aria-invalid", "true");
  change("Último vencimento (opcional)", "");
  await confirm("Criar rascunho");
  await disappeared();
  expect(await screen.findByRole("link", { name: "Modelo sintético" })).toBeVisible();
  change("Situação da despesa fixa", "active");
  await waitFor(() => expect(screen.queryByRole("link", { name: "Modelo sintético" })).not.toBeInTheDocument());
  change("Situação da despesa fixa", "draft");
  change("Unidade", unitId());
  expect(await screen.findByRole("link", { name: "Modelo sintético" })).toBeVisible();
});
it("envia modelo, esconde decisão do criador, outro aprova, título tem link e ativo editado avisa", async () => {
  const r = await model();
  const own = mount(<RecurringDetailPage id={r.id} />, fin());
  await userEvent.click(await screen.findByRole("button", { name: "Enviar para aprovação" }));
  await confirm("Confirmar ação");
  await disappeared();
  expect(await screen.findByText("A aprovar")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Aprovar" })).not.toBeInTheDocument();
  own.unmount();
  const other = mount(<RecurringDetailPage id={r.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Aprovar" }));
  expect(screen.getByText(/Os títulos dos próximos 30 dias são gerados agora/)).toBeVisible();
  await confirm("Confirmar ação");
  await disappeared();
  expect(await screen.findByText("Ativa")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Alterar" }));
  expect(
    await screen.findByText("A alteração volta o modelo para a aprovação. Os títulos já gerados não mudam."),
  ).toBeVisible();
  change("Valor", "20,00");
  await confirm("Salvar modelo");
  await disappeared();
  expect(await screen.findByText("A aprovar")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Aprovar" })).not.toBeInTheDocument();
  other.unmount();
  const title = db().titles.find((t) => t.meta?.recurringPayableId === r.id)!;
  mount(<TitleDetailPage id={title.id} />);
  expect(await screen.findByRole("link", { name: "Despesa fixa" })).toHaveAttribute(
    "href",
    `/financeiro/despesas-fixas/${r.id}`,
  );
});
it.each(["reject", "end", "cancel"] as const)("modelo %s exige motivo e mostra linha do tempo", async (action) => {
  const r = await model(action === "reject" ? "pending_approval" : action === "end" ? "active" : "draft");
  mount(<RecurringDetailPage id={r.id} />);
  await userEvent.click(
    await screen.findByRole("button", {
      name: { reject: "Recusar", end: "Excluir", cancel: "Excluir" }[action],
    }),
  );
  if (action === "reject") {
    await confirm("Confirmar ação");
    expect(screen.getByLabelText("Motivo")).toHaveAttribute("aria-invalid", "true");
  } else expect(screen.getByRole("button", { name: "Confirmar exclusão" })).toBeDisabled();
  change("Motivo", "Motivo sintético");
  if (action === "reject") await confirm("Confirmar ação");
  else await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  await disappeared();
  expect(await screen.findByText("Motivo: Motivo sintético")).toBeVisible();
  if (action !== "reject")
    expect(screen.getByRole("button", { name: "Alterar" })).toHaveAttribute("aria-disabled", "true");
});
it("alertas apontam para as listas novas", async () => {
  await createFinanceMock(fin()).createPaidTitle(bill());
  await model("pending_approval");
  mount(<FinanceDashboardPage />);
  expect(await screen.findByRole("link", { name: "Consultar conferências pendentes" })).toHaveAttribute(
    "href",
    "/financeiro/pagar?conferencia=pendente",
  );
  expect(screen.getByRole("link", { name: "Consultar despesas fixas a aprovar" })).toHaveAttribute(
    "href",
    "/financeiro/despesas-fixas?status=pending_approval",
  );
});

it("pedido pendente prevalece mesmo quando a sessão devolve o histórico em ordem inversa", async () => {
  const previous = await request("income");
  await createCashMock(manager()).rejectReversal(previous.id, { note: "Rever comprovante" });
  const api = createCashMock(reception());
  await api.requestReversal(previous.sessionId, {
    target: previous.target,
    targetId: previous.targetId,
    reason: "Comprovante revisado",
  });
  const original = api.current.bind(api);
  vi.spyOn(api, "current").mockImplementation(async (q) => {
    const result = await original(q);
    if (result.session) result.session.reversalRequests.reverse();
    return result;
  });
  vi.mocked(cashData.createCashData).mockReturnValue(api);
  mount(<CashPage />, reception());
  expect(await screen.findByText("Estorno pedido — aguardando decisão")).toBeVisible();
  expect(screen.getByRole("button", { name: "Retirar pedido" })).toBeEnabled();
  expect(screen.queryByText(/Estorno recusado: Rever comprovante/)).not.toBeInTheDocument();
});
