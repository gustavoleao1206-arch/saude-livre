import { createRequire } from "node:module";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { manualExpenseCategories } from "@/features/finance/category-options";
import { FiscalAssessmentsPage } from "@/features/fiscal/assessments";
import { commerceMockControls, getCommerceStore } from "@/mocks/commerce/store";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { getAssessmentStore } from "@/mocks/fiscal/assessments";
import { createFiscalMock } from "@/mocks/fiscal/data";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";
import { reception } from "../commerce/fixtures";
import { admin, setup } from "./fixtures";

/** ADR-0057 §2 e §3: a apuração mensal de CBS e IBS, uma por empresa, e as contas a pagar que ela gera. */

vi.mock("next/navigation", () => ({
  usePathname: () => "/fiscal/apuracao",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
}));
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run(node: Element, options: unknown): Promise<{ violations: unknown[] }>;
};
const violations = async (node: Element) =>
  (await axe.run(node, { rules: { "color-contrast": { enabled: false } } })).violations;

/** 10 de fevereiro de 2027: janeiro terminou e ainda está aberto. */
const at = (iso: string) => {
  vi.setSystemTime(new Date(iso));
  commerceMockControls.now = iso;
};
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setup();
  at("2027-02-10T15:00:00Z");
});
afterEach(() => vi.useRealTimers());

const company = () => admin().units[0]!.legalEntityCnpj.slice(0, 8);
const api = () => createFiscalMock(admin());
const mount = (session = admin()) =>
  render(
    <SessionProvider session={session}>
      <FiscalAssessmentsPage />
    </SessionProvider>,
  );
/** Os números de janeiro: um CNPJ só, para a conta caber na cabeça. */
const january = (cbs: [string, string], ibs: [string, string]) => {
  getAssessmentStore(admin()).figures = [
    {
      month: "2027-01",
      legalEntityId: admin().units[0]!.legalEntityId,
      cbs: { debits: cbs[0], credits: cbs[1] },
      ibs: { debits: ibs[0], credits: ibs[1] },
    },
  ];
};
const summary = () => screen.findByRole("table", { name: /^CBS e IBS de/ });
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(within(screen.getByRole("dialog")).getByLabelText(label), { target: { value } });

it("fecha o mês, gera as contas a pagar e leva o saldo a recuperar para o mês seguinte", async () => {
  january(["100.00", "30.00"], ["10.00", "25.00"]);
  const { container } = mount();
  const table = await summary();
  expect(table).toHaveAccessibleName("CBS e IBS de janeiro de 2027");
  expect(within(table).getByRole("row", { name: /^A pagar/ })).toHaveTextContent("R$ 70,00R$ 0,00");
  expect(within(table).getByRole("row", { name: /^Saldo para o mês seguinte/ })).toHaveTextContent("R$ 0,00R$ 15,00");
  expect(within(table).getByRole("row", { name: /^Vencimento/ })).toBeVisible();
  expect(screen.getByText("Valores da Receita ainda não informados")).toBeVisible();
  expect(await violations(container)).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: "Fechar a apuração de janeiro de 2027" }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText("IBS a recuperar").nextSibling).toHaveTextContent("R$ 15,00");
  expect(await violations(dialog)).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Fechar a apuração" }));
  expect(await screen.findByText(/apuração fechada\. As contas a pagar já estão no Financeiro/)).toBeVisible();

  const titles = screen.getByRole("table", { name: "Contas a pagar desta apuração" });
  const link = within(titles).getByRole("link", { name: "CBS" });
  expect(within(titles).queryByText("IBS")).toBeNull();
  const title = getCommerceStore(admin()).titles.find((t) => t.origin === "tax_assessment")!;
  expect(link).toHaveAttribute("href", `/financeiro/titulos/${title.id}`);
  expect(title).toMatchObject({ direction: "payable", gross: "70.00", status: "open" });
  // A aprovação cabe a outra pessoa, e o valor não muda pelo Financeiro.
  const finance = createFinanceMock(admin());
  expect(await finance.title(title.id)).toMatchObject({ approvalRequired: true });
  await expect(finance.updateTitle(title.id, { version: 1, description: "Outra" })).rejects.toMatchObject({
    code: "finance.invalid_transition",
  });
  expect(await finance.updateTitle(title.id, { version: 1, dueOn: "2027-02-25" })).toMatchObject({
    dueOn: "2027-02-25",
  });

  fireEvent.change(screen.getByLabelText("Mês"), { target: { value: "2027-02" } });
  const february = await screen.findByRole("table", { name: "CBS e IBS de fevereiro de 2027" });
  expect(within(february).getByRole("row", { name: /^Saldo a recuperar do mês anterior/ })).toHaveTextContent(
    "R$ 0,00− R$ 15,00",
  );
  expect(screen.getByText("Mês em andamento")).toBeVisible();
});

it("reabre só o último fechamento e cancela a conta ainda não paga", async () => {
  january(["100.00", "0.00"], ["0.00", "0.00"]);
  await api().closeAssessment({
    company: company(),
    month: "2027-01",
    expected: { cbs: "100.00", ibs: "0.00" },
    acknowledged: ["official_missing"],
  });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Reabrir janeiro de 2027" }));
  type("Motivo", "Faltou uma nota");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Reabrir a apuração" }));
  expect(await screen.findByText("Janeiro de 2027: apuração reaberta.")).toBeVisible();
  expect(screen.getByText(/Reaberta por .*: Faltou uma nota/)).toBeVisible();
  expect(getCommerceStore(admin()).titles.find((t) => t.origin === "tax_assessment")!.status).toBe("cancelled");
  expect(screen.getByRole("button", { name: "Fechar a apuração de janeiro de 2027" })).toBeVisible();
});

it("fechada de novo depois de paga, não manda aprovar conta nenhuma; a guia se informa na conta paga", async () => {
  january(["100.00", "0.00"], ["0.00", "0.00"]);
  const close = {
    company: company(),
    month: "2027-01",
    expected: { cbs: "100.00", ibs: "0.00" },
    acknowledged: ["official_missing" as const],
  };
  const first = await api().closeAssessment(close);
  const finance = createFinanceMock(getMockSession("financeiro"));
  const read = () => finance.title(first.titles[0]!.id);
  await finance.approveTitle(first.titles[0]!.id, { version: (await read()).version });
  const account = getCommerceStore(admin()).accounts.find((a) => a.kind === "bank")!;
  await finance.createSettlement({
    accountId: account.id,
    settledOn: "2027-02-10",
    lines: [{ titleId: first.titles[0]!.id, principal: "100.00" }],
  });
  await api().reopenAssessment(first.closings[0]!.id, { reason: "Faltou uma nota" });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Fechar a apuração de janeiro de 2027" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Fechar a apuração" }));
  expect(await screen.findByText(/apuração fechada\. O que já foi pago cobre o imposto do mês\./)).toBeVisible();
  expect(
    await finance.updateTitle(first.titles[0]!.id, { version: (await read()).version, documentNumber: "1-2" }),
  ).toMatchObject({ status: "settled", documentNumber: "1-2" });
});

it("a conta de CBS e IBS não se escolhe nem se grava à mão", async () => {
  const finance = createFinanceMock(admin());
  const { items } = await finance.categories({});
  const automatic = items.find((c) => c.systemKey === "consumption_taxes")!;
  expect(manualExpenseCategories(items)).not.toContain(automatic);
  expect(manualExpenseCategories(items).length).toBeGreaterThan(0);
  await expect(
    finance.createTitle({
      direction: "payable",
      unitId: admin().activeUnitId!,
      counterparty: { kind: "other", name: "Receita Federal" },
      categoryId: automatic.id,
      description: "CBS do mês",
      dueOn: "2027-02-26",
      amount: "10.00",
    }),
  ).rejects.toMatchObject({ code: "validation_failed" });
});

it("ajusta, desfaz o ajuste e compara com os valores da Receita", async () => {
  january(["100.00", "30.00"], ["10.00", "4.00"]);
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Lançar ajuste" }));
  type("Imposto", "cbs");
  type("Valor", "5,50");
  type("Motivo", "Compensação da Receita");
  const save = () => within(screen.getByRole("dialog")).getByRole("button", { name: "Lançar ajuste" });
  fireEvent.click(save());
  expect(await within(screen.getByRole("dialog")).findAllByText("Selecione o efeito")).not.toHaveLength(0);
  type("Efeito", "decrease");
  fireEvent.click(save());
  expect(await screen.findByText("Ajuste lançado.")).toBeVisible();
  expect(within(await summary()).getByRole("row", { name: /^Ajustes/ })).toHaveTextContent("− R$ 5,50R$ 0,00");
  expect(within(await summary()).getByRole("row", { name: /^A pagar/ })).toHaveTextContent("R$ 64,50R$ 6,00");

  fireEvent.click(screen.getByRole("button", { name: "Informar os valores" }));
  for (const [label, value] of [
    ["Débitos de CBS", "94,50"],
    ["Créditos de CBS", "30,00"],
    ["Saldo de CBS", "64,50"],
    ["Débitos de IBS", "10,00"],
    ["Créditos de IBS", "3,00"],
    ["Saldo de IBS", "7,00"],
  ] as const)
    type(label, value);
  expect(await violations(screen.getByRole("dialog"))).toEqual([]);
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Salvar valores" }));
  const compared = await screen.findByRole("table", { name: "Comparação com a apuração da Receita" });
  expect(within(compared).getByRole("row", { name: /^CBS: saldo/ })).toHaveTextContent("R$ 64,50 a pagar");
  expect(within(compared).getByRole("row", { name: /^IBS: saldo/ })).toHaveTextContent("R$ 1,00");
  expect(screen.getByText("Diferença para a apuração da Receita")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: /^Desfazer o ajuste de CBS/ }));
  type("Motivo", "Lançado duas vezes");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Desfazer o ajuste" }));
  expect(await screen.findByText("Ajuste desfeito.")).toBeVisible();
  expect(screen.getByText("Nenhum ajuste neste mês.")).toBeVisible();
});

it("a apuração que mudou durante a conferência volta com os valores de agora", async () => {
  january(["100.00", "0.00"], ["0.00", "0.00"]);
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Fechar a apuração de janeiro de 2027" }));
  january(["120.00", "0.00"], ["0.00", "0.00"]);
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Fechar a apuração" }));
  expect(await screen.findByText(/A apuração mudou enquanto você conferia/)).toBeVisible();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(screen.getByRole("row", { name: /^A pagar/ })).toHaveTextContent("R$ 120,00"));
  expect(getAssessmentStore(admin()).closings).toHaveLength(0);
});

it("pendência que impede some com o botão de fechar; mês posterior espera o anterior", async () => {
  getAssessmentStore(admin()).extraIssues = [
    {
      key: "without_rule",
      severity: "blocking",
      label: "Valor sem alíquota cadastrada no dia",
      count: null,
      amount: "300.00",
      month: null,
    },
  ];
  mount();
  expect(await screen.findByText("Uma pendência impede o fechamento.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Abrir a Configuração fiscal" })).toHaveAttribute(
    "href",
    "/fiscal/configuracao",
  );
  expect(screen.queryByRole("button", { name: /^Fechar a apuração/ })).toBeNull();
  at("2027-03-10T15:00:00Z");
  getAssessmentStore(admin()).extraIssues = [];
  fireEvent.change(screen.getByLabelText("Mês"), { target: { value: "2027-02" } });
  expect(await screen.findByText(/Feche antes a apuração de janeiro de 2027/)).toBeVisible();
});

it("2026 é ano de teste: só consulta, com a comparação da vacina separada", async () => {
  at("2026-12-19T15:00:00Z");
  mount();
  expect(await screen.findByText(/2026 é ano de teste/)).toBeVisible();
  expect(screen.getByRole("row", { name: /^Seria a pagar/ })).toBeVisible();
  for (const name of [/^Fechar a apuração/, "Lançar ajuste", "Informar os valores"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  fireEvent.change(screen.getByLabelText("Valor da aplicação por dose"), { target: { value: "30,00" } });
  fireEvent.click(screen.getByRole("button", { name: "Comparar" }));
  const split = await screen.findByRole("table", { name: "Imposto com a vacina junto e separada" });
  expect(within(split).getByRole("row", { name: /^Como é hoje/ })).toHaveTextContent(
    "R$ 1.000,00R$ 3,60R$ 0,40R$ 4,00",
  );
  expect(within(split).getByRole("row", { name: /^Com a aplicação/ })).toHaveTextContent(
    "R$ 300,00R$ 1,08R$ 0,12R$ 1,20",
  );
  expect(screen.getByText(/Separada, o imposto seria R\$ 2,80 menor/)).toBeVisible();
  fireEvent.change(screen.getByLabelText("Mês"), { target: { value: "2027-01" } });
  expect(screen.getByRole("alert")).toHaveTextContent("Escolha um mês entre janeiro de 2026 e o mês atual.");
  expect(screen.queryByRole("table")).toBeNull();
});

it("quem só lê não vê as ações; o gerente e a recepção não entram", async () => {
  const reader: C.SessionContext = {
    ...admin(),
    networkPermissions: admin().networkPermissions.filter((p) => p !== "fiscal.assessment.manage"),
  };
  const { unmount } = mount(reader);
  await summary();
  for (const name of [/^Fechar a apuração/, "Lançar ajuste", "Informar os valores"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  unmount();
  for (const session of [getMockSession("gerente"), reception()]) {
    const { unmount } = mount(session);
    expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
    unmount();
  }
});

it("o crédito confirmado entra no mês escolhido, e nunca num mês fechado", async () => {
  const { creditMonth } = await import("@/mocks/fiscal/assessments");
  const cnpj = admin().units[0]!.legalEntityCnpj;
  const month = (first: string, asked: string | null, kind: "confirmation" | "correction" | "reversal") =>
    creditMonth(admin(), { cnpj, first, month: asked, kind });
  expect(month("2026-12", null, "confirmation")).toBe("2026-12");
  expect(month("2027-01", null, "confirmation")).toBe("2027-01");
  expect(month("2027-01", null, "reversal")).toBe("2027-02");
  expect(() => month("2026-12", "2027-01", "confirmation")).toThrow();
  january(["1.00", "0.00"], ["0.00", "0.00"]);
  await api().closeAssessment({
    company: company(),
    month: "2027-01",
    expected: { cbs: "1.00", ibs: "0.00" },
    acknowledged: ["official_missing"],
  });
  expect(month("2027-01", null, "confirmation")).toBe("2027-02");
  expect(() => month("2027-01", "2027-01", "confirmation")).toThrow();
});
