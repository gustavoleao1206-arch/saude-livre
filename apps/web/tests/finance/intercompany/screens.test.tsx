import type { ReactNode } from "react";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { getMockSession } from "@/mocks/session";
import { IntercompanyPage } from "@/features/finance/intercompany/page";
import { IntercompanySettingsCard } from "@/features/finance/intercompany/settings";
import { CommercePage } from "@/features/sales/shared";
import {
  intercompanySettings,
  intercompanyBalance,
  intercompanyEntries,
  intercompanyClosings,
  intercompanyClosing,
  intercompanyEntities,
} from "@/mocks/intercompany/fixtures";
import { installBrowserMocks } from "../../browser-mocks";

const calls = vi.hoisted(() => ({
  settings: vi.fn(),
  updateSettings: vi.fn(),
  balance: vi.fn(),
  entries: vi.fn(),
  closings: vi.fn(),
  closing: vi.fn(),
  close: vi.fn(),
  reverse: vi.fn(),
}));
vi.mock("@/features/finance/intercompany-data", () => ({ createIntercompanyData: () => calls }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/financeiro/acerto-entre-cnpjs",
}));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.clearAllMocks();
  Object.values(calls).forEach((call) => call.mockReset());
  calls.settings.mockResolvedValue(intercompanySettings);
  calls.updateSettings.mockResolvedValue({ ...intercompanySettings, version: 2 });
  calls.balance.mockResolvedValue(intercompanyBalance);
  calls.entries.mockResolvedValue(intercompanyEntries);
  calls.closings.mockResolvedValue(intercompanyClosings);
  calls.closing.mockResolvedValue(intercompanyClosing);
  calls.close.mockResolvedValue(intercompanyClosing);
  calls.reverse.mockResolvedValue({ ...intercompanyClosing, status: "reversed", can: { reverse: false } });
});
const all: C.PermissionCode[] = [
  "finance.read",
  "finance.intercompany.close",
  "finance.approve",
  "admin.settings.manage",
  "finance.settings.manage",
];
function mount(node: ReactNode = <IntercompanyPage />, networkPermissions: C.PermissionCode[] = all) {
  const session = { ...getMockSession("admin"), permissions: all, networkPermissions };
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
const click = (name: string) => userEvent.setup().click(screen.getByRole("button", { name }));
const tab = (name: string) => userEvent.setup().click(screen.getByRole("tab", { name }));
const confirm = () => userEvent.setup().click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));

it("mostra a prévia, chave desligada e saldo; fecha somente após validar e confirmar", async () => {
  mount();
  await screen.findByRole("button", { name: "Fechar o mês" });
  expect(screen.getByText("Doses e transferências entre CNPJs estão desligadas na rede.")).toBeVisible();
  expect(screen.getAllByText("12.ABC.345/01DE-35").length).toBeGreaterThan(0);
  change("Mês da prévia", "2026-11");
  await click("Fechar o mês");
  expect(screen.getByText("Gera um título a pagar no CNPJ devedor e um a receber no credor, por par.")).toBeVisible();
  change("Vencimento", "2020-01-01");
  await click("Confirmar fechamento");
  expect(await screen.findByText("O vencimento deve ser hoje ou depois.")).toBeVisible();
  expect(calls.close).not.toHaveBeenCalled();
  change("Vencimento", "2099-01-01");
  change("Observação", "Acerto mensal conferido");
  await click("Confirmar fechamento");
  expect(calls.close).not.toHaveBeenCalled();
  await confirm();
  await click("Confirmar fechamento");
  await waitFor(() =>
    expect(calls.close).toHaveBeenCalledWith({
      competence: "2026-11",
      dueOn: "2099-01-01",
      note: "Acerto mensal conferido",
    }),
  );
  expect(await screen.findByText("Fechamento nº 12 concluído.")).toBeVisible();
});
it.each([
  [{ ...intercompanyBalance, closable: false, monthEnded: false }, "O mês ainda não terminou"],
  [{ ...intercompanyBalance, closable: false, closing: { id: intercompanyClosing.id, number: 12 } }, "Mês já fechado"],
  [{ ...intercompanyBalance, closable: false, entries: 0, pairs: [] }, "Não há linhas em aberto"],
])("explica a prévia não fechável", async (balance, message) => {
  calls.balance.mockResolvedValue(balance);
  mount();
  expect(await screen.findByText(new RegExp(message))).toBeVisible();
  expect(screen.queryByRole("button", { name: "Fechar o mês" })).not.toBeInTheDocument();
});
it("permissão local não autoriza ler nem chama a fachada", () => {
  mount(<IntercompanyPage />, []);
  expect(screen.getByText("Esta área é do Financeiro de rede.")).toBeVisible();
  for (const call of Object.values(calls)) expect(call).not.toHaveBeenCalled();
});
it("leitura de rede sem fechamento esconde a ação", async () => {
  mount(<IntercompanyPage />, ["finance.read"]);
  await screen.findByText("Saldo por par de CNPJs");
  expect(screen.queryByRole("button", { name: "Fechar o mês" })).not.toBeInTheDocument();
});
it("filtra o extrato por mês, CNPJ dos dois lados, tipo e linhas abertas; mostra estorno negativo", async () => {
  mount();
  await tab("Extrato");
  expect(await screen.findByText("-R$ 55,00")).toBeVisible();
  expect(screen.getByText("-1")).toBeVisible();
  expect(screen.getByText("Valor negativo · estorno")).toBeVisible();
  expect(screen.getByText("Estorno")).toBeVisible();
  expect(screen.getByText("Transferência nº 42")).toBeVisible();
  change("Mês do extrato", "2026-10");
  change("CNPJ de qualquer lado", intercompanyEntities[1]!.legalEntityId);
  change("Tipo", "transfer");
  await userEvent.setup().click(screen.getByLabelText("Só em aberto"));
  await waitFor(() =>
    expect(calls.entries).toHaveBeenLastCalledWith(
      expect.objectContaining({
        competence: "2026-10",
        legalEntityId: intercompanyEntities[1]!.legalEntityId,
        kind: "transfer",
        open: "true",
        cursor: undefined,
      }),
    ),
  );
});
it("carrega mais pelo cursor e o filtro reinicia a paginação", async () => {
  calls.entries
    .mockResolvedValueOnce({ items: [intercompanyEntries.items[0]], nextCursor: "proxima" })
    .mockResolvedValue({ items: [intercompanyEntries.items[1]], nextCursor: null });
  mount();
  await tab("Extrato");
  await screen.findByRole("button", { name: "Carregar mais" });
  await click("Carregar mais");
  await screen.findByText("Transferência nº 42");
  expect(screen.getByText("-R$ 55,00")).toBeVisible();
  expect(calls.entries).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: "proxima" }));
  change("Tipo", "transfer");
  await waitFor(() =>
    expect(calls.entries).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: undefined, kind: "transfer" })),
  );
  await waitFor(() => expect(screen.queryByText("-R$ 55,00")).not.toBeInTheDocument());
});
it("lista fechamentos, mostra unidades e links reais; estorna com motivo e confirmação", async () => {
  mount();
  await tab("Fechamentos");
  await screen.findByRole("button", { name: "Ver fechamento nº 12" });
  expect(screen.getByText("Estornado")).toBeVisible();
  await click("Ver fechamento nº 12");
  await screen.findByRole("button", { name: "Estornar" });
  expect(screen.getByRole("link", { name: "Ver título a receber" })).toHaveAttribute(
    "href",
    `/financeiro/titulos/${intercompanyClosing.pairs[0]!.receivableTitleId}`,
  );
  expect(screen.getByRole("link", { name: "Ver título a pagar" })).toHaveAttribute(
    "href",
    `/financeiro/titulos/${intercompanyClosing.pairs[0]!.payableTitleId}`,
  );
  expect(screen.getByText("A receber · Serraria · demonstração")).toBeVisible();
  await click("Estornar");
  expect(
    screen.getByText("Cancela os dois títulos de cada par, e as linhas voltam para o próximo fechamento."),
  ).toBeVisible();
  change("Motivo do estorno", "ab");
  await confirm();
  await click("Confirmar estorno");
  expect(calls.reverse).not.toHaveBeenCalled();
  change("Motivo do estorno", "x".repeat(501));
  await click("Confirmar estorno");
  expect(calls.reverse).not.toHaveBeenCalled();
  change("Motivo do estorno", "Revisão do acerto");
  calls.closing.mockResolvedValue({ ...intercompanyClosing, status: "reversed", can: { reverse: false } });
  await click("Confirmar estorno");
  await waitFor(() =>
    expect(calls.reverse).toHaveBeenCalledWith(intercompanyClosing.id, { version: 1, reason: "Revisão do acerto" }),
  );
  await screen.findByText(/Fechamento nº 12 estornado/);
  expect(screen.queryByRole("button", { name: "Estornar" })).not.toBeInTheDocument();
});
it("não oferece estorno quando can.reverse é falso", async () => {
  calls.closing.mockResolvedValue({ ...intercompanyClosing, can: { reverse: false } });
  mount();
  await tab("Fechamentos");
  await screen.findByRole("button", { name: "Ver fechamento nº 12" });
  await click("Ver fechamento nº 12");
  await screen.findByRole("link", { name: "Ver título a pagar" });
  expect(screen.queryByRole("button", { name: "Estornar" })).not.toBeInTheDocument();
});
it("apresenta vazios no extrato e nos fechamentos", async () => {
  calls.entries.mockResolvedValue({ items: [], nextCursor: null });
  calls.closings.mockResolvedValue({ items: [], nextCursor: null });
  mount();
  await tab("Extrato");
  expect(await screen.findByText("Nenhum repasse neste mês.")).toBeVisible();
  await tab("Fechamentos");
  expect(await screen.findByText("Nenhum fechamento ainda.")).toBeVisible();
});
it("mostra esqueleto durante a leitura", () => {
  calls.balance.mockReturnValue(new Promise(() => {}));
  calls.settings.mockReturnValue(new Promise(() => {}));
  mount();
  expect(screen.getAllByRole("status", { name: "Carregando dados" })).toHaveLength(2);
});
it.each(["intercompany.month_open", "intercompany.already_closed", "intercompany.nothing_to_close"] as const)(
  "mostra o problema %s na prévia",
  async (code) => {
    calls.balance.mockRejectedValue(new ProblemError(problemFromCode(code)));
    mount();
    expect(await screen.findByText(C.problemCodeInfo(code).message)).toBeVisible();
  },
);
it.each(["intercompany.closing_settled", "intercompany.self_reversal"] as const)(
  "preserva o problema %s no estorno",
  async (code) => {
    calls.reverse.mockRejectedValue(new ProblemError(problemFromCode(code)));
    mount();
    await tab("Fechamentos");
    await screen.findByRole("button", { name: "Ver fechamento nº 12" });
    await click("Ver fechamento nº 12");
    await screen.findByRole("button", { name: "Estornar" });
    await click("Estornar");
    change("Motivo do estorno", "Conferência do acerto");
    await confirm();
    await click("Confirmar estorno");
    expect(await screen.findByText(C.problemCodeInfo(code).message)).toBeVisible();
  },
);
it.each([
  [["admin.settings.manage"], true, false],
  [["finance.read", "finance.settings.manage"], false, true],
  [["finance.read"], false, false],
  [all, true, true],
] as [C.PermissionCode[], boolean, boolean][])(
  "configuração respeita as permissões de rede %j",
  async (permissions, toggle, fee) => {
    mount(<IntercompanySettingsCard />, permissions);
    await screen.findByText(/Taxa por dose: R\$/);
    expect(!!screen.queryByRole("switch")).toBe(toggle);
    expect(!!screen.queryByLabelText("Taxa por dose (R$)")).toBe(fee);
  },
);
it("permissões apenas locais não carregam configurações", () => {
  mount(<IntercompanySettingsCard />, []);
  expect(calls.settings).not.toHaveBeenCalled();
  expect(screen.queryByRole("switch")).not.toBeInTheDocument();
});
it("salva só a chave com a versão lida", async () => {
  mount(<IntercompanySettingsCard />, ["admin.settings.manage"]);
  await screen.findByRole("switch");
  expect(screen.getByText("Ligue só depois da palavra do contador e do acordo entre os CNPJs.")).toBeVisible();
  await userEvent.setup().click(screen.getByRole("switch"));
  await click("Salvar chave da rede");
  await waitFor(() => expect(calls.updateSettings).toHaveBeenCalledWith({ version: 1, crossEntityEnabled: true }));
});
it("valida e salva taxa brasileira sem enviar a chave", async () => {
  mount(<IntercompanySettingsCard />, ["finance.read", "finance.settings.manage"]);
  await screen.findByLabelText("Taxa por dose (R$)");
  expect(screen.getByText("Vale para as doses aplicadas depois da mudança.")).toBeVisible();
  change("Taxa por dose (R$)", "1.000,01");
  await click("Salvar taxa por dose");
  expect(await screen.findByText("A taxa por dose vai até R$ 1.000,00")).toBeVisible();
  expect(calls.updateSettings).not.toHaveBeenCalled();
  change("Taxa por dose (R$)", "12,50");
  await click("Salvar taxa por dose");
  await waitFor(() => expect(calls.updateSettings).toHaveBeenCalledWith({ version: 1, feePerDose: "12.50" }));
});
it("recarrega e avisa no conflito de versão antes de novo envio", async () => {
  calls.updateSettings.mockRejectedValueOnce(new ProblemError(problemFromCode("resource.version_conflict")));
  mount(<IntercompanySettingsCard />);
  await screen.findByLabelText("Taxa por dose (R$)");
  change("Taxa por dose (R$)", "10,00");
  calls.settings.mockResolvedValue({ ...intercompanySettings, feePerDose: "8.00", version: 2 });
  await click("Salvar taxa por dose");
  expect(await screen.findByText(/Confira os novos valores antes de salvar novamente/)).toBeVisible();
  await waitFor(() => expect(screen.getByLabelText("Taxa por dose (R$)")).toHaveValue("8,00"));
  change("Taxa por dose (R$)", "10,00");
  await click("Salvar taxa por dose");
  await waitFor(() => expect(calls.updateSettings).toHaveBeenLastCalledWith({ version: 2, feePerDose: "10.00" }));
});
it("o menu financeiro só mostra o acerto com leitura de rede", () => {
  const { unmount } = mount(
    <CommercePage title="Financeiro" finance permission="finance.read">
      <p>Conteúdo</p>
    </CommercePage>,
    [],
  );
  expect(screen.queryByRole("link", { name: "Acerto entre CNPJs" })).not.toBeInTheDocument();
  unmount();
  mount(
    <CommercePage title="Financeiro" finance permission="finance.read">
      <p>Conteúdo</p>
    </CommercePage>,
    ["finance.read"],
  );
  expect(screen.getByRole("link", { name: "Acerto entre CNPJs" })).toHaveAttribute(
    "href",
    "/financeiro/acerto-entre-cnpjs",
  );
});
it("abas e diálogo funcionam por teclado e mantêm o foco", async () => {
  mount();
  await screen.findByRole("button", { name: "Fechar o mês" });
  const user = userEvent.setup();
  screen.getByRole("tab", { name: "Prévia do mês" }).focus();
  await user.keyboard("{ArrowRight}");
  expect(screen.getByRole("tab", { name: "Extrato" })).toHaveFocus();
  await screen.findByText("Estorno");
  await user.keyboard("{ArrowLeft}");
  await screen.findByRole("button", { name: "Fechar o mês" });
  const button = screen.getByRole("button", { name: "Fechar o mês" });
  button.focus();
  await user.keyboard("{Enter}");
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByLabelText("Vencimento")).toHaveFocus();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(button).toHaveFocus());
});

it("esconde os nomes da auditoria e mostra o identificador de quem fechou", async () => {
  const closing = {
    ...intercompanyClosing,
    closed: { ...intercompanyClosing.closed, name: "NOME QUE NÃO DEVE APARECER" },
  };
  calls.closings.mockResolvedValue({ items: [closing], nextCursor: null });
  calls.closing.mockResolvedValue(closing);
  mount();
  await tab("Fechamentos");
  await screen.findByRole("button", { name: "Ver fechamento nº 12" });
  expect(screen.getByText(`Usuário ${closing.closed.userId}`)).toBeVisible();
  await click("Ver fechamento nº 12");
  await screen.findByRole("button", { name: "Estornar" });
  expect(screen.queryByText(closing.closed.name)).not.toBeInTheDocument();
});
it("não consulta mês inválido e reinicia com um mês válido", async () => {
  mount();
  await screen.findByRole("button", { name: "Fechar o mês" });
  calls.balance.mockClear();
  change("Mês da prévia", "");
  await screen.findByText("Selecione um mês válido.");
  expect(calls.balance).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Fechar o mês" })).not.toBeInTheDocument();
  change("Mês da prévia", "2026-01");
  await waitFor(() => expect(calls.balance).toHaveBeenCalledWith("2026-01"));
});
it("não cria títulos para o par com líquido zero", async () => {
  calls.balance.mockResolvedValue({
    ...intercompanyBalance,
    pairs: intercompanyBalance.pairs.map((pair) => ({
      ...pair,
      creditAmount: "50.00",
      debitAmount: "50.00",
      netAmount: "0.00",
    })),
  });
  mount();
  expect(await screen.findByText("Não gera títulos")).toBeVisible();
  expect(screen.getByRole("button", { name: "Fechar o mês" })).toBeVisible();
});
it.each(["Extrato", "Fechamentos"])("exibe erro e permite recarregar %s", async (name) => {
  const api = name === "Extrato" ? calls.entries : calls.closings;
  api.mockRejectedValueOnce(new ProblemError(problemFromCode("internal_error")));
  mount();
  await tab(name);
  expect(await screen.findByText(C.problemCodeInfo("internal_error").message)).toBeVisible();
  await click("Recarregar");
  await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
});
it("paginação de fechamentos mantém os já carregados", async () => {
  calls.closings
    .mockResolvedValueOnce({ items: [intercompanyClosings.items[0]], nextCursor: "fechamentos-2" })
    .mockResolvedValueOnce({ items: [intercompanyClosings.items[1]], nextCursor: null });
  mount();
  await tab("Fechamentos");
  await screen.findByRole("button", { name: "Carregar mais" });
  await click("Carregar mais");
  expect(await screen.findByRole("button", { name: "Ver fechamento nº 11" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Ver fechamento nº 12" })).toBeVisible();
  expect(calls.closings).toHaveBeenLastCalledWith({ cursor: "fechamentos-2", limit: 20 });
});
it("um conflito no estorno recarrega a decisão can.reverse", async () => {
  calls.reverse.mockRejectedValueOnce(new ProblemError(problemFromCode("resource.version_conflict")));
  mount();
  await tab("Fechamentos");
  await screen.findByRole("button", { name: "Ver fechamento nº 12" });
  await click("Ver fechamento nº 12");
  await screen.findByRole("button", { name: "Estornar" });
  await click("Estornar");
  change("Motivo do estorno", "Conferência mensal");
  await confirm();
  calls.closing.mockResolvedValue({ ...intercompanyClosing, version: 2, can: { reverse: false } });
  await click("Confirmar estorno");
  expect(await screen.findByText(/Dados recarregados; confira antes de tentar novamente/)).toBeVisible();
  await waitFor(() => expect(calls.closing).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("button", { name: "Estornar" })).not.toBeInTheDocument();
});
