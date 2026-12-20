import { createRequire } from "node:module";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { otherExpenseCategories } from "@/features/finance/category-options";
import { ReconciliationPage } from "@/features/finance/reconciliation";
import { withoutItemPath } from "@/features/finance/reconciliation-resolve";
import * as financeData from "@/features/finance/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { SessionProvider } from "@/lib/session/session-provider";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { getCommerceStore } from "@/mocks/commerce/store";
import { newTitle } from "@/mocks/commerce/titles";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";
import { admin, cid, manager, reset } from "../commerce/fixtures";
import { ofxFile } from "../support/ofx";

/** ADR-0059: o extrato do banco, o que falta de cada lado e o destino de cada lançamento. */

vi.mock("next/navigation", () => ({
  usePathname: () => "/financeiro/conciliacao",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run(node: Element, options: unknown): Promise<{ violations: unknown[] }>;
};
const violations = async (node: Element) =>
  (await axe.run(node, { rules: { "color-contrast": { enabled: false } } })).violations;

beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
});
const BANK = cid(200);
const fin = () => getMockSession("financeiro");
const api = () => createFinanceMock(fin());
const mount = (props: { tab?: string; account?: string } = {}, session = fin()) =>
  render(
    <SessionProvider session={session}>
      <ReconciliationPage {...props} />
    </SessionProvider>,
  );
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const lines = () => screen.findByRole("table", { name: "Lançamentos do banco: a conciliar" });
const resolve = async (memo: RegExp) => {
  await lines();
  await userEvent.setup().click(screen.getByRole("button", { name: memo }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByLabelText("O que é este dinheiro?");
  return dialog;
};
const db = () => getCommerceStore(admin());
const expenseId = () => otherExpenseCategories(db().categories)[0]!.id;
/** Lançamentos do banco de 14/11, fora do extrato da semente. */
const upload = (lines: { amount: string; memo: string; on?: string }[], account = BANK) =>
  api().uploadBankStatement(
    account,
    ofxFile({
      from: "2026-11-14",
      to: "2026-11-14",
      lines: lines.map((l) => ({ on: "2026-11-14", ...l })),
    }),
  );
const receivable = (amount: string, name: string, extra: object = {}) =>
  api().createTitle({
    direction: "receivable",
    unitId: admin().activeUnitId!,
    counterparty: { kind: "other", name },
    categoryId:
      db().categories.find((c) => c.direction === "income" && c.status === "active" && !c.systemKey)?.id ??
      db().categories.find((c) => c.systemKey === "other_income")!.id,
    description: `Aluguel ${name}`,
    dueOn: "2026-11-14",
    amount,
    ...extra,
  });
const options = (label: string) =>
  within(screen.getByLabelText(label))
    .getAllByRole("option")
    .map((o) => o.textContent);
const result = (text: string) => screen.findByText(text);

it("mostra o que falta, a diferença explicada e concilia as sugestões conferidas", async () => {
  const user = userEvent.setup();
  const { container } = mount();
  expect(await screen.findByText(/Extrato de 25\/10\/2026 a 13\/11\/2026/)).toBeVisible();
  expect(screen.getByText("Diferença de saldo em 13/11/2026")).toBeVisible();
  await user.click(screen.getByText("De onde vem a diferença"));
  expect(screen.getByText("Do banco, a conciliar")).toBeVisible();
  expect(await violations(container)).toEqual([]);

  await user.click(await screen.findByRole("button", { name: "Conferir 3 sugestões" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getAllByRole("checkbox")).toHaveLength(3);
  expect(await violations(dialog)).toEqual([]);
  // A pessoa tira uma e confirma as outras duas.
  await user.click(within(dialog).getByRole("checkbox", { name: /PIX RECEBIDO/ }));
  await user.click(within(dialog).getByRole("button", { name: "Conciliar 2 lançamentos" }));
  await result("2 lançamentos conciliados.");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await waitFor(async () =>
    expect((await api().bankLines({ accountId: BANK, status: "pending" })).items).toHaveLength(5),
  );
  expect(await screen.findByRole("button", { name: "Conferir 1 sugestão" })).toBeVisible();
  // No celular, cada célula leva o rótulo da coluna dela.
  expect(
    within(await lines())
      .getAllByRole("row")[1]!
      .querySelector("td:last-child"),
  ).toHaveAttribute("data-label", "Ações");
});

it("o par que não passa aparece no lugar dele, e os outros seguem sem ele", async () => {
  const user = userEvent.setup();
  mount();
  await user.click(await screen.findByRole("button", { name: "Conferir 3 sugestões" }));
  // Enquanto a tela estava aberta, outra pessoa confirmou o depósito.
  await api().confirmDeposit(cid(1080), { receivedAmount: "200.00", receivedOn: "2026-11-12" });
  await user.click(screen.getByRole("button", { name: "Conciliar 3 lançamentos" }));
  const refused = await screen.findByText(/Este par não passou/);
  expect(refused.closest("li")).toHaveTextContent("DEPOSITO EM DINHEIRO");
  const pair = screen.getByRole("checkbox", { name: /DEPOSITO EM DINHEIRO/ });
  expect(pair).toBeInvalid();
  expect(pair).toHaveAccessibleDescription(/Este par não passou/);
  await user.click(pair);
  await user.click(screen.getByRole("button", { name: "Conciliar 2 lançamentos" }));
  await result("2 lançamentos conciliados.");
});

it("fechar depois de uma recusa busca as sugestões de novo", async () => {
  const user = userEvent.setup();
  mount();
  await user.click(await screen.findByRole("button", { name: "Conferir 3 sugestões" }));
  // Outra pessoa baixou a conta do boleto por fora.
  await api().createSettlement({
    accountId: BANK,
    settledOn: "2026-11-01",
    lines: [{ titleId: cid(1043), principal: "123.45" }],
  });
  await user.click(screen.getByRole("button", { name: "Conciliar 3 lançamentos" }));
  await screen.findByText(/Este par não passou/);
  await user.keyboard("{Escape}");
  expect(await screen.findByRole("button", { name: "Conferir 2 sugestões" })).toBeVisible();
});

it("a sugestão com retenção mostra o que quita e o que fica retido", async () => {
  newTitle(
    db(),
    fin(),
    {
      unitId: admin().activeUnitId!,
      direction: "payable",
      origin: "manual",
      status: "approved",
      flags: ["approval_waived"],
      amount: "1000.00",
      dueOn: "2026-11-14",
      description: "Serviço de limpeza",
      counterparty: { kind: "other", id: null, name: "Prestador Exemplo" },
    },
    undefined,
    [{ tax: "iss", amount: "50.00" }],
  );
  await upload([{ amount: "-950.00", memo: "TED PRESTADOR" }]);
  mount();
  await userEvent.setup().click(await screen.findByRole("button", { name: "Conferir 4 sugestões" }));
  expect(await screen.findByRole("checkbox", { name: /TED PRESTADOR/ })).toHaveAccessibleName(
    /Quita R\$\s1\.000,00, com R\$\s50,00 de retenção na fonte/,
  );
});

it("a conta aberta não troca quando as pendências dela acabam", async () => {
  const second = db().accounts.filter((a) => a.kind === "bank")[1]!;
  await upload([{ amount: "10.00", memo: "CREDITO NA OUTRA CONTA" }], second.id);
  db().bank.lines = db().bank.lines.filter((l) => l.accountId !== BANK || l.memo.startsWith("CREDITO"));
  mount();
  const dialog = await resolve(/Resolver CREDITO EM CONTA PARCEIRO/);
  change("O que é este dinheiro?", "ignored");
  fireEvent.change(within(dialog).getByLabelText("Motivo"), { target: { value: "duplicate" } });
  await userEvent.setup().click(within(dialog).getByRole("button", { name: "Ignorar" }));
  await result("Lançamento ignorado.");
  expect(await screen.findByText("Nada a conciliar")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Banco sintético 1" })).toBeVisible();
  expect(screen.getByLabelText("Conta bancária")).toHaveValue(BANK);
});

it("com dúvida, a pessoa escolhe: nada vem marcado", async () => {
  // Duas contas de R$ 70,00 para um crédito só.
  await receivable("70.00", "Parceiro Um");
  await receivable("70.00", "Parceiro Dois");
  await upload([{ amount: "70.00", memo: "TED DUVIDOSA" }]);
  const view = mount();
  let dialog = await resolve(/Resolver TED DUVIDOSA/);
  expect(within(dialog).getByLabelText("O que é este dinheiro?")).toHaveValue("title");
  expect(within(dialog).getByText("Há 2 opções com este valor. Escolha a certa.")).toBeVisible();
  for (const option of within(dialog).getAllByRole("checkbox")) expect(option).not.toBeChecked();
  expect(within(dialog).queryByLabelText("Valor da baixa")).not.toBeInTheDocument();
  view.unmount();

  // Uma baixa já feita com o mesmo valor: nem o destino vem escolhido.
  const other = (await receivable("70.00", "Parceiro Três")).items[0]!;
  await api().createSettlement({
    accountId: BANK,
    settledOn: "2026-11-14",
    lines: [{ titleId: other.id, principal: "70.00" }],
  });
  mount();
  dialog = await resolve(/Resolver TED DUVIDOSA/);
  expect(within(dialog).getByLabelText("O que é este dinheiro?")).toHaveValue("");
  expect(within(dialog).getByText("Há 3 opções com este valor. Escolha a certa.")).toBeVisible();
});

it("a tarifa vira despesa paga e a conciliação pode ser desfeita", async () => {
  const user = userEvent.setup();
  mount();
  const dialog = await resolve(/Resolver TARIFA PACOTE/);
  change("O que é este dinheiro?", "entry");
  await within(dialog).findByLabelText("Categoria");
  expect(within(dialog).getByLabelText("Descrição")).toHaveValue("Tarifa bancária");
  expect(await violations(dialog)).toEqual([]);
  await user.click(within(dialog).getByRole("button", { name: "Registrar despesa e conciliar" }));
  expect(await within(dialog).findAllByText(/Selecione a categoria/)).not.toHaveLength(0);
  change("Categoria", expenseId());
  await user.click(within(dialog).getByRole("button", { name: "Registrar despesa e conciliar" }));
  await result("Despesa registrada e conciliada.");

  change("Situação", "reconciled");
  await user.click(await screen.findByRole("button", { name: /Ver TARIFA PACOTE/ }));
  const detail = await screen.findByRole("dialog");
  expect(await within(detail).findByText("Lançamento novo")).toBeVisible();
  expect(within(detail).getByRole("link", { name: "Tarifa bancária" })).toHaveAttribute(
    "href",
    expect.stringContaining("/financeiro/baixas/"),
  );
  await user.click(within(detail).getByText("Desfazer esta conciliação"));
  fireEvent.change(within(detail).getByLabelText("Motivo"), { target: { value: "Categoria errada" } });
  await user.click(within(detail).getByRole("button", { name: "Desfazer" }));
  await result("Conciliação desfeita. O lançamento do banco voltou para A conciliar.");
  // Só o par é desfeito: a despesa continua no CRM.
  change("Situação", "crm");
  expect(await screen.findByRole("table", { name: "Lançamentos só no CRM" })).toHaveTextContent("Tarifa bancária");
});

it("o histórico com nome de pessoa não vira descrição da receita", async () => {
  mount();
  const dialog = await resolve(/Resolver CREDITO EM CONTA PARCEIRO/);
  change("O que é este dinheiro?", "entry");
  expect(await within(dialog).findByLabelText("Descrição")).toHaveValue("");
  expect(within(dialog).getByLabelText("Descrição")).toHaveAccessibleDescription(/não escreva nome/);
  expect(dialog.querySelector("form")).not.toHaveTextContent("PARCEIRO EXEMPLO");
});

it("a baixa parcial e a com juros fecham com o valor do banco", async () => {
  const user = userEvent.setup();
  mount();
  // O PIX de R$ 100,00 cai numa conta de R$ 100,00: muda o principal e a soma deixa de bater.
  const dialog = await resolve(/Resolver PIX RECEBIDO/);
  expect(within(dialog).getByLabelText("O que é este dinheiro?")).toHaveValue("title");
  expect(within(dialog).getByLabelText("Valor da baixa")).toHaveValue("100,00");
  change("Valor da baixa", "90,00");
  expect(within(dialog).getByText("Faltam R$ 10,00 para o valor do banco")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Dar baixa e conciliar" }));
  expect(await within(dialog).findByText(/A soma precisa ser igual/)).toBeVisible();
  await user.click(within(dialog).getByText("Juros, multa ou desconto"));
  change("Juros", "10,00");
  expect(within(dialog).getByText("Igual ao valor do banco")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Dar baixa e conciliar" }));
  await result("Baixa de 1 conta registrada e conciliada.");
});

it("o que sobra da conta pode virar desconto, e a recusa da API volta no campo", async () => {
  const user = userEvent.setup();
  await upload([
    { amount: "96.00", memo: "TED COM DESCONTO" },
    { amount: "60.00", memo: "TED ABAIXO" },
  ]);
  mount();
  const pick = (dialog: HTMLElement) =>
    user.click(within(dialog).getByRole("checkbox", { name: /PIX a confirmar · venda nº 21/ }));
  let dialog = await resolve(/Resolver TED ABAIXO/);
  change("O que é este dinheiro?", "title");
  await pick(dialog);
  expect(within(dialog).getByLabelText("Valor da baixa")).toHaveValue("60,00");
  expect(within(dialog).getByText("Ficam R$ 40,00 em aberto nesta conta.")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Lançar como desconto" }));
  expect(within(dialog).getByLabelText("Valor da baixa")).toHaveValue("100,00");
  expect(within(dialog).getByLabelText("Desconto")).toHaveValue("40,00");
  await user.click(within(dialog).getByRole("button", { name: "Dar baixa e conciliar" }));
  await waitFor(() => expect(within(dialog).getByLabelText("Desconto")).toBeInvalid());
  await user.keyboard("{Escape}");

  dialog = await resolve(/Resolver TED COM DESCONTO/);
  change("O que é este dinheiro?", "title");
  await pick(dialog);
  await user.click(within(dialog).getByRole("button", { name: "Lançar como desconto" }));
  expect(within(dialog).getByText("Igual ao valor do banco")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Dar baixa e conciliar" }));
  await result("Baixa de 1 conta registrada e conciliada.");
});

it("marcar outra conta guarda o que já foi digitado, e contas de donos diferentes não vão juntas", async () => {
  const user = userEvent.setup();
  await receivable("70.00", "Parceiro Um");
  await upload([{ amount: "175.00", memo: "TED DE DUAS CONTAS" }]);
  mount();
  const dialog = await resolve(/Resolver TED DE DUAS CONTAS/);
  change("O que é este dinheiro?", "title");
  await user.click(within(dialog).getByRole("checkbox", { name: /PIX a confirmar/ }));
  change("Juros", "5,00");
  const second = within(dialog).getByRole("checkbox", { name: /Aluguel Parceiro Um/ });
  await user.click(second);
  expect(within(dialog).getByLabelText("Juros · conta 1")).toHaveValue("5,00");
  expect(within(dialog).getByText("Igual ao valor do banco")).toBeVisible();
  expect(within(dialog).getByText(/A baixa junta vale para contas da mesma empresa/)).toBeVisible();
  expect(within(dialog).getByRole("link", { name: "Contas a receber" })).toHaveAttribute("href", "/financeiro/receber");
  const spy = vi.spyOn(financeData, "createFinanceData");
  await user.click(within(dialog).getByRole("button", { name: "Dar baixa e conciliar" }));
  expect(await within(dialog).findAllByText(/A baixa junta vale/)).toHaveLength(2);
  expect(spy).not.toHaveBeenCalled();
  await user.click(second);
  expect(within(dialog).getByLabelText("Juros")).toHaveValue("5,00");
});

it("duas contas da mesma empresa vão na mesma baixa", async () => {
  const user = userEvent.setup();
  await upload([{ amount: "60.02", memo: "TED DA EMPRESA" }]);
  mount();
  const dialog = await resolve(/Resolver TED DA EMPRESA/);
  change("O que é este dinheiro?", "title");
  for (const parcel of ["1/3", "3/3"])
    await user.click(
      within(dialog).getByRole("checkbox", { name: new RegExp(`Fatura da venda nº 20 · parcela ${parcel}`) }),
    );
  expect(within(dialog).queryByText(/A baixa junta vale/)).not.toBeInTheDocument();
  expect(within(dialog).getByText("Igual ao valor do banco")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Dar baixa e conciliar" }));
  await result("Baixa de 2 contas registrada e conciliada.");
});

it("a conta desativada e o dinheiro de antes do saldo inicial só se ligam ou ficam de fora", async () => {
  db().movements.push({
    id: crypto.randomUUID(),
    accountId: BANK,
    unitId: null,
    kind: "opening",
    amount: "500.00",
    refId: crypto.randomUUID(),
    reversesId: null,
    at: "2026-11-10T12:00:00Z",
    businessDate: "2026-11-10",
  });
  const view = mount();
  await lines();
  change("Situação", "ignored");
  await userEvent.setup().click(await screen.findByRole("button", { name: /Resolver CREDITO EM CONTA PARCEIRO/ }));
  expect(await screen.findByText(/Anterior ao saldo inicial da conta \(10\/11\/2026\)/)).toBeVisible();
  for (const label of options("O que é este dinheiro?")) expect(label).not.toMatch(/Baixa|Receita|Transferência/);
  view.unmount();

  db().accounts.find((a) => a.id === BANK)!.status = "inactive";
  mount();
  const dialog = await resolve(/Resolver PIX RECEBIDO/);
  expect(within(dialog).getByText(/Esta conta está desativada/)).toBeVisible();
  for (const label of options("O que é este dinheiro?")) expect(label).not.toMatch(/Baixa|Receita|Transferência/);
});

it("liga vários lançamentos do banco a um do CRM, achado pela busca", async () => {
  const user = userEvent.setup();
  const title = (await receivable("55.00", "Parceiro Um")).items[0]!;
  await api().createSettlement({
    accountId: BANK,
    settledOn: "2026-10-26",
    lines: [{ titleId: title.id, principal: "55.00" }],
  });
  await upload([
    { amount: "30.00", memo: "PARTE UM" },
    { amount: "25.00", memo: "PARTE DOIS" },
  ]);
  mount();
  await lines();
  await user.click(screen.getByRole("checkbox", { name: /Escolher PARTE UM/ }));
  expect(screen.getByText(/1 escolhido · soma R\$\s30,00/)).toBeVisible();
  await user.click(screen.getByRole("checkbox", { name: /Escolher PARTE DOIS/ }));
  expect(screen.getByText(/2 escolhidos · soma R\$\s55,00/)).toHaveAttribute("role", "status");
  await user.click(screen.getByRole("button", { name: "Resolver juntos" }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByLabelText("O que é este dinheiro?");
  change("O que é este dinheiro?", "match");
  expect(within(dialog).queryByRole("checkbox", { name: /Aluguel Parceiro Um/ })).not.toBeInTheDocument();
  change("Valor no CRM", "55,0x");
  expect(await within(dialog).findByText(/Informe o valor em reais/)).toBeVisible();
  expect(within(dialog).getByLabelText("Valor no CRM")).toBeInvalid();
  change("Valor no CRM", "55,00");
  await user.click(await within(dialog).findByRole("checkbox", { name: /Aluguel Parceiro Um/ }));
  // A busca muda, e o que foi escolhido continua à vista.
  change("Valor no CRM", "99,99");
  await waitFor(() => expect(within(dialog).getAllByRole("checkbox")).toHaveLength(1));
  expect(within(dialog).getByRole("checkbox", { name: /Aluguel Parceiro Um/ })).toBeChecked();
  expect(await violations(dialog)).toEqual([]);
  await user.click(within(dialog).getByRole("button", { name: "Conciliar" }));
  await result("Lançamento conciliado.");
});

it("escolhe dois lançamentos que se anulam e ignora outro com motivo", async () => {
  const user = userEvent.setup();
  mount();
  await lines();
  await user.click(screen.getByRole("checkbox", { name: /Escolher TED RECEBIDA CLIENTE/ }));
  await user.click(screen.getByRole("checkbox", { name: /Escolher ESTORNO TED/ }));
  await user.click(screen.getByRole("button", { name: "Resolver juntos" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByLabelText("O que é este dinheiro?")).toHaveValue("offset");
  await user.click(within(dialog).getByRole("button", { name: "Anular os dois" }));
  await result("Lançamentos anulados entre si.");

  const other = await resolve(/Resolver CREDITO EM CONTA PARCEIRO/);
  change("O que é este dinheiro?", "ignored");
  fireEvent.change(within(other).getByLabelText("Motivo"), { target: { value: "other" } });
  await user.click(within(other).getByRole("button", { name: "Ignorar" }));
  expect(await within(other).findAllByText(/Explique por que/)).not.toHaveLength(0);
  fireEvent.change(within(other).getByLabelText("Explicação"), { target: { value: "Dinheiro de terceiros" } });
  await user.click(within(other).getByRole("button", { name: "Ignorar" }));
  await result("Lançamento ignorado.");
  change("Situação", "ignored");
  expect(await screen.findByText("Dinheiro de terceiros")).toBeVisible();
});

it("o repasse com desconto da adquirente pede a categoria da diferença", async () => {
  const user = userEvent.setup();
  await api().uploadBankStatement(
    BANK,
    ofxFile({
      from: "2026-11-14",
      to: "2026-11-14",
      lines: [{ on: "2026-11-14", amount: "190.00", memo: "REPASSE CARTAO" }],
    }),
  );
  mount();
  const dialog = await resolve(/Resolver REPASSE CARTAO/);
  change("O que é este dinheiro?", "card");
  await user.click(within(dialog).getByRole("checkbox", { name: /Maquininha sintética · vence em 14\/11\/2026/ }));
  expect(within(dialog).getByText("Passa R$ 5,02 do valor do banco")).toBeVisible();
  await within(dialog).findByLabelText("Categoria da diferença");
  expect(await violations(dialog)).toEqual([]);
  await user.click(within(dialog).getByRole("button", { name: "Dar baixa no repasse e conciliar" }));
  expect(await within(dialog).findAllByText(/Explique a diferença acima de R\$ 1,00/)).not.toHaveLength(0);
  const fees = db().categories.find((c) => c.systemKey === "card_fees")!.id;
  change("Categoria da diferença", fees);
  // Com o débito, sobra em vez de faltar: a categoria de despesa não serve mais.
  const debit = within(dialog).getByRole("checkbox", { name: /Débito do adquirente · estorno sintético/ });
  expect(debit).not.toBeChecked();
  await user.click(debit);
  expect(within(dialog).getByText("Faltam R$ 4,98 para o valor do banco")).toBeVisible();
  expect(await within(dialog).findByLabelText("Categoria da diferença")).toHaveValue("");
  await user.click(debit);
  expect(await within(dialog).findByLabelText("Categoria da diferença")).toHaveValue("");
  fireEvent.change(within(dialog).getByLabelText("Justificativa"), { target: { value: "Aluguel da maquininha" } });
  await user.click(within(dialog).getByRole("button", { name: "Dar baixa no repasse e conciliar" }));
  expect(await within(dialog).findAllByText(/Selecione a categoria do ajuste/)).not.toHaveLength(0);
  change("Categoria da diferença", fees);
  await user.click(within(dialog).getByRole("button", { name: "Dar baixa no repasse e conciliar" }));
  await result("Repasse baixado e conciliado.");
});

it("o débito da adquirente vem marcado quando fecha o repasse", async () => {
  const user = userEvent.setup();
  await upload([{ amount: "185.02", memo: "REPASSE CARTAO" }]);
  mount();
  const dialog = await resolve(/Resolver REPASSE CARTAO/);
  expect(within(dialog).getByLabelText("O que é este dinheiro?")).toHaveValue("");
  change("O que é este dinheiro?", "card");
  expect(within(dialog).queryByRole("checkbox", { name: /estorno sintético/ })).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole("checkbox", { name: /Maquininha sintética · vence em 14\/11\/2026/ }));
  expect(within(dialog).getByRole("checkbox", { name: /estorno sintético/ })).toBeChecked();
  expect(within(dialog).getByText("Igual ao valor do banco")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Dar baixa no repasse e conciliar" }));
  await result("Repasse baixado e conciliado.");
});

it("o repasse com parcelas demais explica como baixar em partes", async () => {
  const acquirer = db().acquirers[0]!;
  for (let i = 0; i <= C.MAX_SETTLEMENT_LINES; i++)
    newTitle(db(), admin(), {
      unitId: admin().activeUnitId!,
      direction: "receivable",
      origin: "card",
      amount: "1.00",
      dueOn: "2026-11-13",
      description: `Parcela ${i}`,
      counterparty: { kind: "acquirer", id: acquirer.id, name: acquirer.name },
    });
  await upload([{ amount: "101.00", memo: "REPASSE GRANDE" }]);
  mount();
  const dialog = await resolve(/Resolver REPASSE GRANDE/);
  change("O que é este dinheiro?", "card");
  expect(within(dialog).getByText("101 parcelas")).toBeVisible();
  expect(within(dialog).getByText(/São mais de 100 parcelas/)).toHaveTextContent(
    "dê a baixa em Contas a receber, com a data do banco (14/11/2026), e volte em “Já está no CRM”.",
  );
  expect(within(dialog).queryByRole("checkbox", { name: /vence em 13\/11\/2026/ })).not.toBeInTheDocument();
});

it("envia o extrato depois da prévia e explica o arquivo recusado", async () => {
  const user = userEvent.setup({ applyAccept: false });
  mount();
  const input = await screen.findByLabelText("Arquivo do extrato");
  await user.upload(input, new File(["planilha"], "extrato.csv"));
  expect(await screen.findByRole("alert")).toHaveTextContent("não é um extrato em OFX");
  const file = (account?: string) =>
    ofxFile({
      from: "2026-11-01",
      to: "2026-11-14",
      lines: [{ on: "2026-11-14", amount: "12.34", memo: "RENDIMENTO" }],
      balance: "508.99",
      account,
    });
  await user.upload(input, file("99999-9"));
  let dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("A agência ou o número da conta é diferente do cadastro.");
  expect(dialog).toHaveTextContent("Este extrato não é desta conta.");
  expect(within(dialog).getByRole("button", { name: "Enviar" })).toBeDisabled();
  await user.keyboard("{Escape}");
  await user.upload(input, file());
  dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("01/11/2026 a 14/11/2026");
  expect(dialog).toHaveTextContent("R$ 508,99 em 14/11/2026");
  await user.click(within(dialog).getByRole("button", { name: "Enviar" }));
  await result("Extrato enviado: 1 lançamento novo.");
  await user.click(await screen.findByText("Extratos enviados"));
  expect(await screen.findByRole("table", { name: "Extratos enviados" })).toHaveTextContent("1 no arquivo, 1 novo");
});

it("a prévia diz o que fica de fora do arquivo e recusa o que o servidor recusaria", async () => {
  const user = userEvent.setup({ applyAccept: false });
  const bank = db().accounts.find((a) => a.id === BANK)!;
  const month = (from: string, to: string, more: object = {}) => ({ from, to, lines: [], ...more });
  const show = async (file: File) => {
    await user.upload(await screen.findByLabelText("Arquivo do extrato"), file);
    return screen.findByRole("dialog");
  };
  const view = mount();
  // O extrato de outra conta e o lançamento com data futura não entram; o resto segue.
  let dialog = await show(
    ofxFile(
      month("2026-11-01", "2026-11-14", {
        lines: [
          { on: "2026-11-14", amount: "12.34", memo: "RENDIMENTO" },
          { on: "2999-01-01", amount: "-50.00", memo: "AGENDADO" },
        ],
      }),
      month("2026-11-01", "2026-11-14", { bank: "237" }),
    ),
  );
  expect(dialog).toHaveTextContent("É de outro banco: este extrato fica de fora.");
  expect(dialog).toHaveTextContent("Com data futura, ficam de fora1");
  expect(within(dialog).getByRole("button", { name: "Enviar" })).toBeEnabled();
  expect(await violations(dialog)).toEqual([]);
  await user.keyboard("{Escape}");

  dialog = await show(ofxFile(month("2026-09-01", "2026-09-30"), month("2026-11-01", "2026-11-14")));
  expect(dialog).toHaveTextContent("dias sem extrato no meio");
  expect(within(dialog).getByRole("button", { name: "Enviar" })).toBeDisabled();
  view.unmount();

  bank.accountNumber = null;
  mount();
  dialog = await show(ofxFile(month("2026-11-01", "2026-11-14")));
  expect(dialog).toHaveTextContent("Complete o banco, a agência e o número desta conta");
  expect(within(dialog).getByRole("button", { name: "Enviar" })).toBeDisabled();
});

it("filtra por valor e período e avisa o que foi digitado errado", async () => {
  mount();
  await lines();
  change("Valor", "29,90");
  await waitFor(async () => expect(within(await lines()).getAllByRole("row")).toHaveLength(2));
  change("Valor", "abc");
  expect(await screen.findByText(/Informe o valor em reais/)).toBeVisible();
  expect(screen.getByLabelText("Valor")).toHaveAccessibleDescription(/Informe o valor em reais/);
  change("Valor", "");
  change("De", "2026-11-13");
  change("Até", "2026-11-01");
  expect(await screen.findByText(/O fim do período/)).toBeVisible();
  expect(screen.getByLabelText("Até")).toBeInvalid();
});

it("os filtros continuam depois de resolver um lançamento", async () => {
  mount();
  await lines();
  change("Valor", "350,00");
  await waitFor(async () => expect(within(await lines()).getAllByRole("row")).toHaveLength(2));
  const dialog = await resolve(/Resolver CREDITO EM CONTA PARCEIRO/);
  change("O que é este dinheiro?", "ignored");
  fireEvent.change(within(dialog).getByLabelText("Motivo"), { target: { value: "duplicate" } });
  await userEvent.setup().click(within(dialog).getByRole("button", { name: "Ignorar" }));
  await result("Lançamento ignorado.");
  expect(await screen.findByText("Nada a conciliar")).toBeVisible();
  expect(screen.getByLabelText("Valor")).toHaveValue("350,00");
});

it("quem só lê vê a conciliação sem as ações, e quem não vê a conta da rede recebe o aviso", async () => {
  const reader = {
    ...fin(),
    permissions: fin().permissions.filter((p) => p !== "finance.write"),
    networkPermissions: fin().networkPermissions.filter((p) => p !== "finance.write"),
  };
  const view = mount({}, reader);
  await lines();
  for (const name of ["Enviar extrato (OFX)", /Resolver/, /sugest/])
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  view.unmount();
  mount({}, manager());
  expect(await screen.findByText("Nenhuma conta bancária")).toBeVisible();
});

it("sem permissão não consulta a API", () => {
  const spy = vi.spyOn(financeData, "createFinanceData");
  mount({}, getMockSession("aplicador"));
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(spy).not.toHaveBeenCalled();
});

it("cartões do mês e documentos que faltam", async () => {
  const user = userEvent.setup();
  const { container } = mount({ tab: "cartoes" });
  fireEvent.change(await screen.findByLabelText("Mês"), { target: { value: "2026-11" } });
  expect(await screen.findByRole("table", { name: "Parcelas de cartão que vencem no mês" })).toHaveTextContent(
    "Maquininha sintética",
  );
  expect(screen.getByRole("table", { name: "Vencimentos de cartão do mês" })).toHaveTextContent("A vencer");
  expect(await violations(container)).toEqual([]);

  await api().reconcileBank({
    accountId: BANK,
    items: [
      {
        lineIds: [(await api().bankLines({ accountId: BANK, amount: "29.90" })).items[0]!.id],
        resolution: {
          kind: "entry",
          unitId: admin().activeUnitId!,
          categoryId: expenseId(),
          counterparty: { kind: "other", name: "Banco sintético" },
          description: "Tarifa do banco",
        },
      },
    ],
  });
  await user.click(screen.getByRole("tab", { name: "Documentos" }));
  fireEvent.change(await screen.findByLabelText("Mês de competência"), { target: { value: "2026-11" } });
  expect(await screen.findByRole("link", { name: "Tarifa do banco" })).toHaveAttribute(
    "href",
    expect.stringContaining("/financeiro/titulos/"),
  );
  expect(screen.getByText(/1 despesa, R\$ 29,90/)).toBeVisible();
  expect(screen.getByRole("link", { name: "fechamento do mês" })).toHaveAttribute("href", "/contabil/fechamento");
  expect(await violations(container)).toEqual([]);
});

it("o ajuste do repasse e a taxa de fato só aparecem para quem vê o financeiro da rede", async () => {
  await api().createSettlement({
    accountId: BANK,
    settledOn: "2026-11-14",
    lines: [{ titleId: cid(1060), principal: "97.51" }],
  });
  const headers = async () => {
    fireEvent.change(await screen.findByLabelText("Mês"), { target: { value: "2026-11" } });
    const table = await screen.findByRole("table", { name: "Repasses de cartão recebidos no mês" });
    expect(table.querySelector("tbody td:last-child")).toHaveAttribute(
      "data-label",
      within(table).getAllByRole("columnheader").at(-1)!.textContent,
    );
    return within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
  };
  const view = mount({ tab: "cartoes" });
  expect(await headers()).toEqual(expect.arrayContaining(["Ajustes", "Taxa de fato"]));
  view.unmount();
  mount({ tab: "cartoes" }, manager());
  const seen = await headers();
  expect(seen).toContain("Entrou");
  expect(seen).not.toContain("Ajustes");
  expect(seen).not.toContain("Taxa de fato");
  expect(screen.getByText(/só quem vê o financeiro da rede consulta/)).toBeVisible();
});

it("o caminho do erro da API vira o campo do formulário", () => {
  const path = (value: string) =>
    (
      withoutItemPath(
        new ProblemError({
          ...problemFromCode("validation_failed"),
          errors: [{ path: value, message: "x" }],
        }),
      ) as ProblemError
    ).problem.errors![0]!.path;
  expect(path("items.0.resolution.titles.1.principal")).toBe("titles.1.principal");
  expect(path("items.0.lineIds")).toBe("lineIds");
  expect(path("items.0.resolution.adjustment.note")).toBe("note");
  expect(path("items.0.resolution")).toBe("");
  expect(path("items.0")).toBe("");
});
