import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import * as facade from "@/features/accounting/data";
import { ChartPage } from "@/features/accounting/chart";
import { ClosingPage } from "@/features/accounting/closing";
import { EntriesPage } from "@/features/accounting/entries";
import { AccountingExportPage } from "@/features/accounting/export";
import { LossesPage } from "@/features/accounting/losses";
import { StatementPage } from "@/features/accounting/statement";
import { TrialBalancePage } from "@/features/accounting/trial-balance";
import { saveFiscalFile } from "@/features/fiscal/data";
import { createAccountingMock, getAccountingStore, resetAccountingStore } from "@/mocks/accounting/data";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";
import { setup } from "../fiscal/fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/contabil/dre",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/accounting/data", async () => {
  const { createAccountingMock } = await import("@/mocks/accounting/data");
  return { createAccountingData: vi.fn(createAccountingMock) };
});
vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
  saveFiscalFile: vi.fn(),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(facade.createAccountingData).mockImplementation(createAccountingMock);
  setup();
  resetAccountingStore();
});

// Massa fictícia (src/mocks/accounting): outubro aberto e a fechar, novembro em andamento. A Filial tem a raiz da Matriz.
const FILIAL = "11222333000262";
const session = (profile: "admin" | "financeiro" | "auditor" | "gerente" = "financeiro"): C.SessionContext => {
  const base = getMockSession(profile);
  return {
    ...base,
    units: base.units.map((u) => (u.legalEntityCnpj === "11222333000181" ? u : { ...u, legalEntityCnpj: FILIAL })),
  };
};
const mount = (page: React.ReactNode, who = session()) =>
  render(
    <SessionProvider session={who}>
      <main>{page}</main>
    </SessionProvider>,
  );
const pick = (label: string, option: string | RegExp) => {
  const select = screen.getByLabelText<HTMLSelectElement>(label);
  const found = [...select.options].find((o) => (typeof option === "string" ? o.text === option : option.test(o.text)));
  if (!found) throw new Error(`Falta a opção ${String(option)} em ${label}`);
  fireEvent.change(select, { target: { value: found.value } });
};
/** O texto das células da linha cujo cabeçalho é este. */
const row = (name: string | RegExp) => {
  const header = screen.getByRole("rowheader", { name });
  return [...header.closest("tr")!.querySelectorAll("td")].map((td) => td.textContent?.replaceAll("\u00a0", " "));
};

it.each([
  ["DRE", <StatementPage key="dre" />],
  ["Lançamentos", <EntriesPage key="l" />],
  ["Balancete", <TrialBalancePage key="b" />],
  ["Perdas", <LossesPage key="p" />],
  ["Fechamento", <ClosingPage key="f" />],
  ["Plano de contas", <ChartPage key="c" />],
])("%s: o Gerente não entra e nada é buscado", (_, page) => {
  const api = createAccountingMock(session("gerente"));
  const calls = (["context", "closings", "accounts"] as const).map((name) => vi.spyOn(api, name));
  vi.mocked(facade.createAccountingData).mockReturnValue(api);
  mount(page, session("gerente"));
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  for (const call of calls) expect(call).not.toHaveBeenCalled();
});

it("DRE: consolida Matriz e Filial, separa o indedutível e abre os lançamentos da conta", async () => {
  mount(<StatementPage />);
  await screen.findByRole("heading", { name: "Resultado de novembro de 2026" });
  expect(screen.getByText(/Mês em aberto/)).toBeVisible();
  pick("De", "outubro de 2026");
  await screen.findByRole("heading", { name: "Resultado de outubro de 2026 a novembro de 2026" });
  pick("Até", "outubro de 2026");
  await screen.findByRole("heading", { name: "Resultado de outubro de 2026" });
  // Matriz: 600 de receita, 240 de custo, 120 de perda, 150 de aluguel e 110 a classificar. Filial: 300 de receita.
  expect(row("Receita bruta")).toEqual(["R$ 900,00", "100%"]);
  expect(row("Custo dos serviços prestados")).toEqual(["− R$ 360,00", "−40%"]);
  expect(row("Resultado do período")).toEqual(["R$ 280,00", "31,1%"]);
  const loss = screen.getByRole("rowheader", { name: /4\.3\.02 Perdas sem laudo/ });
  expect(loss).toHaveTextContent("Indedutível");
  expect(screen.getByText("Custos e despesas indedutíveis").closest("dl")).toHaveTextContent("R$ 230,00");
  const href = within(loss).getByRole("link").getAttribute("href")!;
  expect(href).toMatch(/^\/contabil\/lancamentos\?escopo=empresa%3A11222333&mes=2026-10&conta=/);

  pick("CNPJ", /^Matriz/);
  await waitFor(() => expect(row("Resultado do período")).toEqual(["− R$ 20,00", "−3,3%"]));
  await userEvent.click(screen.getByRole("checkbox", { name: "Mostrar as contas de cada grupo" }));
  expect(screen.queryByRole("rowheader", { name: /Perdas sem laudo/ })).not.toBeInTheDocument();
});

it("Lançamentos: o endereço escolhe o CNPJ, o mês e a conta; valor inventado é ignorado", async () => {
  const who = session();
  const { items } = await createAccountingMock(who).accounts();
  const bank = items.find((a) => a.code === "1.1.02")!;
  const matriz = `cnpj:${who.units[0]!.legalEntityId}`;
  const view = mount(<EntriesPage from={{ scope: matriz, month: "2026-10", accountId: bank.id }} />);
  const table = await screen.findByRole("region", { name: "Lançamentos de outubro de 2026" });
  expect(screen.getByLabelText("Conta")).toHaveValue(bank.id);
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toHaveTextContent("01/10/2026");
  expect(rows[0]).toHaveTextContent("Sem número até o fechamento");
  const [, , debit, credit] = [...rows[0]!.querySelectorAll("td")];
  expect(debit).toHaveTextContent("1.1.02 Bancos conta movimentoR$ 900,00Ponta Verde");
  expect(credit).toHaveTextContent("2.1.02 Adiantamento de clientesR$ 900,00");
  view.unmount();
  mount(<EntriesPage from={{ scope: "cnpj:x", month: "1999-01", accountId: "y" }} />);
  await screen.findByRole("region", { name: "Lançamentos de novembro de 2026" });
  expect(screen.getByLabelText("CNPJ")).toHaveValue("empresa:11222333");
  expect(screen.getByLabelText("Conta")).toHaveValue("");
});

it("Lançamentos: a busca só vai com duas letras ou mais", async () => {
  const api = createAccountingMock(session());
  const entries = vi.spyOn(api, "entries");
  vi.mocked(facade.createAccountingData).mockReturnValue(api);
  mount(<EntriesPage />);
  await screen.findByRole("region", { name: "Lançamentos de novembro de 2026" });
  await userEvent.type(screen.getByLabelText("Histórico ou documento"), "alu");
  await waitFor(() => expect(entries.mock.lastCall![0]).toMatchObject({ search: "alu" }));
  expect(entries.mock.calls.some(([q]) => q.search === "a")).toBe(false);
  expect(await screen.findByText("Documento: REC-77")).toBeVisible();
  expect(screen.getByText("1 registro carregado")).toBeVisible();
});

it("Balancete: saldo devedor e credor, com o mês anterior somado", async () => {
  mount(<TrialBalancePage />);
  await screen.findByRole("region", { name: "Balancete de novembro de 2026" });
  expect(row("1.1.02 Bancos conta movimento")).toEqual(["R$ 900,00 D", "R$ 900,00", "R$ 0,00", "R$ 1.800,00 D"]);
  expect(row(/^2\.1\.01 Fornecedores/)).toEqual(["R$ 260,00 C", "R$ 0,00", "R$ 150,00", "R$ 410,00 C"]);
  const [, debit, credit] = row("Total do mês");
  expect(debit).toBe(credit);
});

it("Fechamento: cobra as pendências, fecha com os avisos aceitos e reabre com motivo", async () => {
  const who = session();
  const api = createAccountingMock(who);
  const close = vi.spyOn(api, "close");
  vi.mocked(facade.createAccountingData).mockReturnValue(api);
  mount(<ClosingPage />, who);
  expect(await screen.findByText("2 pendências impedem o fechamento.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Fechar outubro/ })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Energia elétrica/ })).toHaveAttribute(
    "href",
    "/contabil/plano-de-contas?aba=vinculos",
  );

  await userEvent.click(screen.getByRole("button", { name: "Dispensar o documento de Conta de luz" }));
  let dialog = within(screen.getByRole("dialog"));
  await userEvent.click(dialog.getByRole("button", { name: "Dispensar" }));
  expect(dialog.getAllByRole("alert")[0]).toBeVisible();
  await userEvent.type(dialog.getByLabelText("Motivo"), "Conta em nome do proprietário do imóvel");
  await userEvent.click(dialog.getByRole("button", { name: "Dispensar" }));
  expect(await screen.findByText("Documento dispensado.")).toBeVisible();
  expect(screen.getByText(/Conta em nome do proprietário do imóvel/)).toBeVisible();
  expect(screen.getByText("Uma pendência impede o fechamento.")).toBeVisible();

  const { categories } = await api.mappings();
  const software = (await api.accounts()).items.find((a) => a.code === "5.3.03")!;
  await api.updateMappings({
    items: categories
      .filter((c) => c.unclassified)
      .map((c) => ({ target: "category" as const, id: c.id, accountId: software.id, costCenterId: null })),
  });
  // A dispensa desfeita volta a cobrar; dispensada de novo, só sobra o aviso.
  await userEvent.click(screen.getByRole("button", { name: "Desfazer a dispensa de Conta de luz" }));
  expect(await screen.findByText(/Dispensa desfeita/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Dispensar o documento de Conta de luz" }));
  dialog = within(screen.getByRole("dialog"));
  await userEvent.type(dialog.getByLabelText("Motivo"), "Conta em nome do proprietário do imóvel");
  await userEvent.click(dialog.getByRole("button", { name: "Dispensar" }));

  await userEvent.click(await screen.findByRole("button", { name: "Fechar outubro de 2026" }));
  dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("region", { name: "Avisos deste fechamento" })).toHaveTextContent(
    "Perdas de vacina sem laudo conferido: 1",
  );
  await userEvent.click(dialog.getByRole("button", { name: "Fechar o mês" }));
  expect(await screen.findByText("Outubro de 2026 fechado.")).toBeVisible();
  expect(close).toHaveBeenCalledWith({ month: "2026-10", acknowledged: ["losses_without_report"], note: null });
  expect(screen.getByRole("heading", { name: "Mês a fechar: novembro de 2026" })).toBeVisible();
  expect(screen.getByText(/O mês ainda não terminou/)).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Reabrir outubro de 2026" }));
  dialog = within(screen.getByRole("dialog"));
  await userEvent.type(dialog.getByLabelText("Motivo"), "Faltou a nota da energia");
  await userEvent.click(dialog.getByRole("button", { name: "Reabrir o mês" }));
  expect(await screen.findByText("Mês reaberto.")).toBeVisible();
  expect(screen.getByText(/Faltou a nota da energia/)).toBeVisible();
  expect(screen.getByRole("heading", { name: "Mês a fechar: outubro de 2026" })).toBeVisible();
});

it("Fechamento: se um aviso novo apareceu, nada fecha e a lista de trás se atualiza", async () => {
  const who = session();
  const store = getAccountingStore(who);
  store.entries = store.entries.filter((e) => !["Conta de luz", "Café e água da equipe"].includes(e.description));
  mount(<ClosingPage />, who);
  await userEvent.click(await screen.findByRole("button", { name: "Fechar outubro de 2026" }));
  store.extraIssues = [
    {
      key: "cash_in_transit",
      severity: "warning",
      label: "Dinheiro em trânsito no fim do mês",
      count: 1,
      amount: "50.00",
      items: [],
    },
  ];
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Fechar o mês" }));
  expect(await screen.findByText(C.problemCodeInfo("accounting.closing_changed").message)).toBeVisible();
  expect(store.closings).toHaveLength(0);
  await waitFor(() =>
    expect(screen.getAllByText("Dinheiro em trânsito no fim do mês", { exact: false }).length).toBeGreaterThan(0),
  );
  // Com a lista nova à vista, a segunda tentativa leva o aviso que faltava.
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Fechar o mês" }));
  expect(await screen.findByText("Outubro de 2026 fechado.")).toBeVisible();
  expect(store.closings[0]!.warnings.map((w) => w.key)).toContain("cash_in_transit");
});

it("Fechamento: o que falta no banco abre a conciliação da conta", async () => {
  const who = session();
  const id = "90000000-0000-4000-8000-000000000200";
  getAccountingStore(who).extraIssues = C.ACCOUNTING_CLOSING_ISSUES.filter((i) => i.key.startsWith("bank_")).map(
    ({ key, severity, label }) => ({
      key,
      severity,
      label,
      count: 1,
      amount: null,
      items: [{ target: "bank_account" as const, id, label: `Conta de ${key}`, on: "2026-10-05", amount: null }],
    }),
  );
  mount(<ClosingPage />, who);
  await userEvent.click(await screen.findByText("Lançamentos do banco a conciliar"));
  await userEvent.click(screen.getByText("Contas bancárias sem o extrato do mês inteiro"));
  for (const key of ["bank_unreconciled", "bank_statement_missing"])
    expect(screen.getByRole("link", { name: `Conta de ${key}` })).toHaveAttribute(
      "href",
      `/financeiro/conciliacao?conta=${id}`,
    );
});

it("Fechamento: o Auditor só lê", async () => {
  mount(<ClosingPage />, session("auditor"));
  expect(await screen.findByText("Conta de luz")).toBeVisible();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

it("Perdas: só vira dedutível com o laudo, a prova e os dados do laudo", async () => {
  const who = session();
  mount(<LossesPage />, who);
  const table = await screen.findByRole("region", { name: "Perdas de vacina e a situação dos documentos" });
  expect(screen.getByText("Indedutíveis até agora").closest("div")).toHaveTextContent("R$ 360,00");
  expect(table).toHaveTextContent("Falta: prova da inutilização");
  expect(table).toHaveTextContent("Sem descarte registrado");
  // Sem os dois documentos, a conferência não abre.
  expect(within(table).getAllByRole("button")).toHaveLength(1);
  await userEvent.click(within(table).getByRole("button", { name: "Conferir do lote EX-02" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("region", { name: "Documentos do descarte" })).toHaveTextContent("Laudo fictício.pdf");
  await userEvent.selectOptions(dialog.getByLabelText("Decisão"), "deductible");
  await userEvent.click(dialog.getByRole("button", { name: "Gravar a decisão" }));
  expect(dialog.getAllByText(/Informe o número do laudo/)[0]).toBeVisible();
  await userEvent.type(dialog.getByLabelText("Número do laudo"), "L-10");
  fireEvent.change(dialog.getByLabelText("Data do laudo"), { target: { value: "2026-10-06" } });
  await userEvent.type(dialog.getByLabelText("Quem emitiu o laudo"), "Vigilância Sanitária");
  await userEvent.click(dialog.getByRole("button", { name: "Gravar a decisão" }));
  expect(await screen.findByText("Perda marcada como dedutível.")).toBeVisible();
  await waitFor(() =>
    expect(screen.getByText("Dedutíveis, com laudo conferido").closest("div")).toHaveTextContent("R$ 120,00"),
  );
  expect(screen.queryByText(/Lote EX-02/)).not.toBeInTheDocument();
  pick("Situação", "Todas");
  expect(await screen.findByText(/Lote EX-02/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Ver conferência do lote EX-02" }));
  expect(within(screen.getByRole("dialog")).getByRole("region", { name: "Conferência em vigor" })).toHaveTextContent(
    "Laudo nº L-10, de 06/10/2026, emitido por Vigilância Sanitária",
  );
});

it("Vínculos: aplica a sugestão, escolhe o centro de custo e só grava o que mudou", async () => {
  const who = session();
  const api = createAccountingMock(who);
  const update = vi.spyOn(api, "updateMappings");
  vi.mocked(facade.createAccountingData).mockReturnValue(api);
  mount(<ChartPage tab="vinculos" />, who);
  expect(await screen.findByText(/2 categorias caem em conta/)).toBeVisible();
  expect(screen.getByLabelText("Centro de custo de Energia elétrica")).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Usar a sugestão" }));
  expect(screen.getByText("1 vínculo para salvar")).toBeVisible();
  await userEvent.selectOptions(screen.getByLabelText("Centro de custo de Energia elétrica"), "Administrativo");
  // Voltar ao que estava gravado não conta como mudança.
  const rent = screen.getByLabelText<HTMLSelectElement>("Conta de Aluguel");
  const before = rent.value;
  fireEvent.change(rent, { target: { value: "" } });
  expect(screen.getByText("2 vínculos para salvar")).toBeVisible();
  fireEvent.change(rent, { target: { value: before } });
  await userEvent.click(screen.getByRole("button", { name: "Salvar vínculos" }));
  expect(await screen.findByText("1 vínculo salvo.")).toBeVisible();
  const items = update.mock.calls[0]![0].items;
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ target: "category", costCenterId: getAccountingStore(who).centers[0]!.id });
  expect(screen.getByText(/1 categoria cai em conta/)).toBeVisible();
  await userEvent.click(screen.getByRole("checkbox", { name: "Só as que faltam" }));
  expect(screen.queryByLabelText("Conta de Aluguel")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Conta de Café da equipe")).toBeVisible();
});

it("Contas: cria dentro de um grupo, recusa o código repetido e protege a conta automática", async () => {
  mount(<ChartPage />);
  await screen.findByRole("region", { name: "Plano de contas" });
  await userEvent.click(screen.getByRole("button", { name: "Nova conta" }));
  let dialog = within(screen.getByRole("dialog"));
  // O Ativo não circulante usa só a conta Imobilizado (ADR-0058).
  const groups = [...dialog.getByLabelText<HTMLSelectElement>("Grupo").options].map((o) => o.text);
  expect(groups).toContain("1.1 Ativo circulante");
  expect(groups).not.toContain("1.2 Ativo não circulante");
  await userEvent.selectOptions(dialog.getByLabelText("Grupo"), "5.3 Administrativas");
  await userEvent.type(dialog.getByLabelText("Código"), "5.3.03");
  await userEvent.type(dialog.getByLabelText("Nome"), "Cafezinho");
  await userEvent.click(dialog.getByRole("button", { name: "Criar conta" }));
  expect((await dialog.findAllByText(C.problemCodeInfo("accounting.code_taken").message))[0]).toBeVisible();
  await userEvent.clear(dialog.getByLabelText("Código"));
  await userEvent.type(dialog.getByLabelText("Código"), "5.3.11");
  await userEvent.click(dialog.getByRole("button", { name: "Criar conta" }));
  expect(await screen.findByText("Conta criada.")).toBeVisible();
  await userEvent.type(screen.getByLabelText("Código ou nome"), "cafe");
  expect(await screen.findByText("5.3.11 Cafezinho")).toBeVisible();

  await userEvent.clear(screen.getByLabelText("Código ou nome"));
  await userEvent.click(screen.getByRole("button", { name: "Editar Vacinas aplicadas" }));
  dialog = within(screen.getByRole("dialog"));
  expect(dialog.queryByLabelText("Situação")).not.toBeInTheDocument();
  await userEvent.click(dialog.getByRole("checkbox", { name: "Dedutível no Lucro Real" }));
  await userEvent.click(dialog.getByRole("button", { name: "Salvar" }));
  expect(await screen.findByText("Conta salva.")).toBeVisible();
  await waitFor(() =>
    expect(screen.getByText("4.1.01 Vacinas aplicadas").closest("tr")).toHaveTextContent("Indedutível"),
  );
});

it("Centros de custo e início: o da unidade não se edita aqui, e o início trava no primeiro fechamento", async () => {
  const who = session();
  mount(<ChartPage tab="centros" />, who);
  expect(await screen.findByRole("button", { name: "Editar Administrativo" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Editar Ponta Verde" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Novo centro de custo" }));
  const dialog = within(screen.getByRole("dialog"));
  await userEvent.type(dialog.getByLabelText("Nome"), "Marketing");
  await userEvent.click(dialog.getByRole("button", { name: "Criar" }));
  expect(await screen.findByText("Marketing")).toBeVisible();

  await userEvent.click(screen.getByRole("tab", { name: "Início" }));
  const month = await screen.findByLabelText("Primeiro mês");
  fireEvent.change(month, { target: { value: "2027-01" } });
  await userEvent.click(screen.getByRole("button", { name: "Mudar o início" }));
  expect(await screen.findByText("janeiro de 2027")).toBeVisible();
  expect(getAccountingStore(who).startMonth).toBe("2027-01");
});

it("Exportação: baixa o diário do CNPJ e do mês no formato escolhido", async () => {
  const who = session("admin");
  const api = createAccountingMock(who);
  const download = vi.spyOn(api, "downloadJournal");
  vi.mocked(facade.createAccountingData).mockReturnValue(api);
  mount(<AccountingExportPage />, who);
  const button = await screen.findByRole("button", { name: "Baixar diário" });
  expect(screen.getByText(/sai marcado como provisório/)).toBeVisible();
  const form = within(button.closest("form")!);
  await userEvent.selectOptions(form.getByLabelText("Formato"), "csv");
  await userEvent.click(button);
  expect(await screen.findByText("Diário baixado.")).toBeVisible();
  expect(download).toHaveBeenCalledWith({ company: "11222333", month: "2026-10", format: "csv" });
  expect(vi.mocked(saveFiscalFile).mock.calls[0]![0].fileName).toBe("diario-contabil_11222333_2026-10_provisorio.csv");
});
