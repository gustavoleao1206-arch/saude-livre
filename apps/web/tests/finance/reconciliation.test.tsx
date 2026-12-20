import { createRequire } from "node:module";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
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
const expenseId = () => otherExpenseCategories(getCommerceStore(admin()).categories)[0]!.id;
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
  await user.click(screen.getByRole("checkbox", { name: /DEPOSITO EM DINHEIRO/ }));
  await user.click(screen.getByRole("button", { name: "Conciliar 2 lançamentos" }));
  await result("2 lançamentos conciliados.");
});

it("a tarifa vira despesa paga e a conciliação pode ser desfeita", async () => {
  const user = userEvent.setup();
  mount();
  const dialog = await resolve(/Resolver TARIFA PACOTE/);
  change("O que é este dinheiro?", "entry");
  await within(dialog).findByLabelText("Categoria");
  expect(within(dialog).getByLabelText("Descrição")).toHaveValue("TARIFA PACOTE DE SERVICOS");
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
  expect(within(detail).getByRole("link", { name: "TARIFA PACOTE DE SERVICOS" })).toHaveAttribute(
    "href",
    expect.stringContaining("/financeiro/baixas/"),
  );
  await user.click(within(detail).getByText("Desfazer esta conciliação"));
  fireEvent.change(within(detail).getByLabelText("Motivo"), { target: { value: "Categoria errada" } });
  await user.click(within(detail).getByRole("button", { name: "Desfazer" }));
  await result("Conciliação desfeita. O lançamento do banco voltou para A conciliar.");
  // Só o par é desfeito: a despesa continua no CRM.
  change("Situação", "crm");
  expect(await screen.findByRole("table", { name: "Lançamentos só no CRM" })).toHaveTextContent("TARIFA PACOTE");
});

it("a baixa parcial e a com juros fecham com o valor do banco", async () => {
  const user = userEvent.setup();
  mount();
  // O PIX de R$ 100,00 cai numa conta de R$ 100,00: muda o principal e a soma deixa de bater.
  const dialog = await resolve(/Resolver PIX RECEBIDO/);
  expect(within(dialog).getByLabelText("O que é este dinheiro?")).toHaveValue("title");
  expect(within(dialog).getByLabelText("Valor da baixa")).toHaveValue("100,00");
  change("Valor da baixa", "90,00");
  expect(within(dialog).getByText("Diferença de R$ 10,00 para o valor do banco")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Dar baixa e conciliar" }));
  expect(await within(dialog).findByText(/A soma precisa ser igual/)).toBeVisible();
  await user.click(within(dialog).getByText("Juros, multa ou desconto"));
  change("Juros", "10,00");
  expect(within(dialog).getByText("Igual ao valor do banco")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Dar baixa e conciliar" }));
  await result("Baixa de 1 conta registrada e conciliada.");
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
  expect(within(dialog).getByText("Diferença de R$ 5,02 para o valor do banco")).toBeVisible();
  await within(dialog).findByLabelText("Categoria da diferença");
  expect(await violations(dialog)).toEqual([]);
  await user.click(within(dialog).getByRole("button", { name: "Dar baixa no repasse e conciliar" }));
  expect(await within(dialog).findAllByText(/Selecione a categoria do ajuste/)).not.toHaveLength(0);
  change("Categoria da diferença", getCommerceStore(admin()).categories.find((c) => c.systemKey === "card_fees")!.id);
  fireEvent.change(within(dialog).getByLabelText("Justificativa"), { target: { value: "Aluguel da maquininha" } });
  await user.click(within(dialog).getByRole("button", { name: "Dar baixa no repasse e conciliar" }));
  await result("Repasse baixado e conciliado.");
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
  expect(dialog).toHaveTextContent("01/11/2026 a 14/11/2026");
  expect(dialog).toHaveTextContent("R$ 508,99 em 14/11/2026");
  await user.click(within(dialog).getByRole("button", { name: "Enviar" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("diferente do cadastro");
  await user.keyboard("{Escape}");
  await user.upload(input, file());
  dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "Enviar" }));
  await result("Extrato enviado: 1 lançamento novo.");
  await user.click(await screen.findByText("Extratos enviados"));
  expect(await screen.findByRole("table", { name: "Extratos enviados" })).toHaveTextContent("1 no arquivo, 1 novo");
});

it("filtra por valor e período e avisa o que foi digitado errado", async () => {
  mount();
  await lines();
  change("Valor", "29,90");
  await waitFor(async () => expect(within(await lines()).getAllByRole("row")).toHaveLength(2));
  change("Valor", "abc");
  expect(await screen.findByText(/Informe o valor em reais/)).toBeVisible();
  change("Valor", "");
  change("De", "2026-11-13");
  change("Até", "2026-11-01");
  expect(await screen.findByText(/O fim do período/)).toBeVisible();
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
  expect(path("items.0.resolution")).toBe("");
  expect(path("items.0")).toBe("");
});
