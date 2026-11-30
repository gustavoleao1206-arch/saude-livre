import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { getCommerceStore } from "@/mocks/commerce/store";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { newTitle } from "@/mocks/commerce/titles";
import { SettlementForm } from "@/features/finance/settlements";
import * as financeData from "@/features/finance/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { TitleDetailPage } from "@/features/finance/titles";
import { TransfersPage } from "@/features/finance/transfers";
import { StatementPage } from "@/features/finance/statement";
import { FinanceDashboardPage } from "@/features/finance/dashboard";
import { installBrowserMocks } from "../browser-mocks";
import { admin, cid, reset } from "./fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/financeiro",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
});
const db = () => getCommerceStore(admin());
const fin = () => getMockSession("financeiro");
const api = () => createFinanceMock(admin());
function mount(node: ReactNode, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function confirm(label: string) {
  const d = within(screen.getByRole("dialog"));
  await userEvent.click(d.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(d.getByRole("button", { name: label }));
}
async function partial() {
  return createFinanceMock(fin()).createSettlement({
    accountId: cid(200),
    settledOn: "2026-11-14",
    lines: [{ titleId: cid(1043), principal: "60" }],
  });
}
it("29: detalhe autoriza com valor máximo e motivo, mostra carimbo e limite na baixa", async () => {
  const f = api();
  const authorize = vi.spyOn(f, "authorizeTitleCharges");
  vi.spyOn(financeData, "createFinanceData").mockReturnValue(f);
  mount(<TitleDetailPage id={cid(1043)} />);
  await userEvent.click(await screen.findByRole("button", { name: "Autorizar encargos/descontos" }));
  change("Valor máximo autorizado", "5,00");
  change("Motivo da autorização", "Encargos acordados");
  await confirm("Confirmar autorização");
  await waitFor(() =>
    expect(authorize).toHaveBeenCalledWith(cid(1043), { version: 1, amount: "5.00", reason: "Encargos acordados" }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByText("Encargos acordados")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Baixar título" }));
  await screen.findByLabelText("Juros · linha 1");
  change("Juros · linha 1", "1,00");
  expect(await screen.findByText("Quem autorizou não registra esta baixa acima do livre.")).toBeVisible();
  expect(screen.getByText(/Juros e multa precisam de autorização. Desconto livre até R\$ 6,17/)).toHaveTextContent(
    "autorizado R$ 5,00",
  );
});
it("29: baixa avisa sem autorização e apresenta recusa no campo de juros", async () => {
  mount(<TitleDetailPage id={cid(1043)} />, fin());
  await userEvent.click(await screen.findByRole("button", { name: "Baixar título" }));
  await screen.findByLabelText("Juros · linha 1");
  change("Conta da baixa", cid(200));
  change("Data da baixa", "2026-11-14");
  change("Juros · linha 1", "1,00");
  expect(screen.getByText(/Solicite autorização no detalhe do título/)).toBeVisible();
  const batches = db().batches.length;
  await confirm("Confirmar baixa");
  expect((await screen.findAllByText(/Passa do que foi autorizado para este título/)).length).toBeGreaterThan(0);
  expect(db().batches).toHaveLength(batches);
});
it("31: abatimento exige motivo, encerra saldo e mostra valor, pessoa e motivo", async () => {
  await partial();
  mount(<TitleDetailPage id={cid(1043)} />);
  await userEvent.click(await screen.findByRole("button", { name: "Abater saldo" }));
  expect(within(screen.getByRole("dialog")).getByText(/63,45.*será encerrado sem movimentar dinheiro/)).toBeVisible();
  await confirm("Confirmar abatimento");
  expect(screen.getByRole("dialog")).toBeVisible();
  change("Motivo do abatimento", "Saldo perdoado");
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar abatimento" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByText("Saldo perdoado")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Baixado" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Estornar" })).not.toBeInTheDocument();
  expect(await api().title(cid(1043))).toMatchObject({ openAmount: "0.00", writtenOff: { amount: "63.45" } });
});
it.each(["recorder", "creator", "local"])("31: esconde abatimento para %s", async (kind) => {
  await partial();
  if (kind === "creator")
    db().titles.find((t) => t.id === cid(1043))!.meta!.created = {
      ...db().titles.find((t) => t.id === cid(1043))!.meta!.created!,
      userId: admin().user.id,
    };
  mount(
    <TitleDetailPage id={cid(1043)} />,
    kind === "recorder" ? fin() : kind === "local" ? { ...admin(), networkPermissions: [] } : admin(),
  );
  await screen.findByRole("heading", { name: "Baixado em parte" });
  expect(screen.queryByRole("button", { name: "Abater saldo" })).not.toBeInTheDocument();
  if (kind === "local")
    expect(screen.queryByRole("button", { name: "Autorizar encargos/descontos" })).not.toBeInTheDocument();
});
it("28: diálogo explica cancelamento junto e exibe detail da devolução já paga", async () => {
  const f = api();
  const detail =
    "A devolução sobre este pagamento já foi paga ao cliente. O pagamento não pode ser anulado; registre a cobrança como conta a receber.";
  vi.spyOn(f, "markTitleNotReceived").mockRejectedValue(
    new ProblemError(problemFromCode("finance.invalid_transition", { detail })),
  );
  vi.spyOn(financeData, "createFinanceData").mockReturnValue(f);
  mount(<TitleDetailPage id={cid(1053)} />);
  await userEvent.click(await screen.findByRole("button", { name: "Não recebido" }));
  expect(screen.getByText(/pendente ou enviada ao Financeiro/)).toHaveTextContent("sua chave PIX será apagada");
  change("Motivo", "Não consta no banco");
  await confirm("Confirmar");
  expect(await screen.findByText(detail)).toBeVisible();
});
it("30: depositante vê aviso e confirmação oculta com diferença, e pode corrigir o valor", async () => {
  const f = api();
  const deposit = await f.createTransfer({
    kind: "deposit",
    fromAccountId: cid(101),
    toAccountId: cid(200),
    amount: "10",
    note: "Depósito próprio",
  });
  const send = vi.spyOn(f, "confirmDeposit");
  vi.spyOn(financeData, "createFinanceData").mockReturnValue(f);
  mount(<TransfersPage />);
  const row = (await screen.findByText("Depósito próprio")).closest("tr")!;
  await userEvent.click(within(row).getByRole("button", { name: "Confirmar depósito" }));
  change("Valor recebido", "9,00");
  expect(await screen.findByText("Outra pessoa confirma o depósito com diferença.")).toBeVisible();
  expect(
    within(screen.getByRole("dialog")).queryByRole("button", { name: "Confirmar recebimento no banco" }),
  ).not.toBeInTheDocument();
  change("Nota da confirmação", "Diferença no depósito");
  await userEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(screen.getByLabelText("Valor recebido"));
  await userEvent.keyboard("{Enter}");
  fireEvent.submit(screen.getByLabelText("Valor recebido").closest("form")!);
  await waitFor(() => expect(screen.getByLabelText("Valor recebido")).toBeEnabled());
  expect(send).not.toHaveBeenCalled();
  await userEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  change("Valor recebido", "10,00");
  await confirm("Confirmar recebimento no banco");
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(deposit.id, expect.objectContaining({ receivedAmount: "10.00" })),
  );
});
it("4b: extrato recusa caixa em uso e explica como voltar a consultar", async () => {
  mount(<StatementPage id={cid(100)} />);
  expect(await screen.findByText(/Conclua a conferência para consultar os movimentos/)).toBeVisible();
  expect(screen.queryByText(/Saldo atual/)).not.toBeInTheDocument();
});
it("0.6.3: fluxo mostra receber e pagar sem vencimento fora da série", async () => {
  mount(<FinanceDashboardPage />);
  expect(await screen.findByText("A receber sem vencimento")).toBeVisible();
  const payable = screen.getByText("A pagar sem vencimento").closest("div")!;
  expect(payable).toHaveTextContent("123,45");
});
it("4b: recusa da conferência mantém detail da API e dados para correção", async () => {
  const f = api();
  vi.spyOn(f, "approveTitle").mockRejectedValue(
    new ProblemError(
      problemFromCode("finance.self_approval", {
        detail: "Você alterou o valor deste título. Outra pessoa deve aprovar.",
      }),
    ),
  );
  vi.spyOn(financeData, "createFinanceData").mockReturnValue(f);
  mount(<TitleDetailPage id={cid(1042)} />);
  await userEvent.click(await screen.findByRole("button", { name: "Aprovar pagamento" }));
  await confirm("Confirmar");
  expect(await screen.findByText("Você alterou o valor deste título. Outra pessoa deve aprovar.")).toBeVisible();
});

it("0.6.4: quem mudou o valor não aprova; outro usuário pode aprovar", async () => {
  const f = api();
  db().titles.find((t) => t.id === cid(1042))!.status = "to_review";
  const changed = await f.updateTitle(cid(1042), { version: 1, amount: "100.00" });
  await createFinanceMock(fin()).reviewTitle(cid(1042), { version: changed.version });
  const view = mount(<TitleDetailPage id={cid(1042)} />);
  expect(await screen.findByText("Você alterou o valor deste título. Outra pessoa deve aprovar.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Aprovar pagamento" })).not.toBeInTheDocument();
  view.unmount();
  mount(<TitleDetailPage id={cid(1042)} />, { ...admin(), user: getMockSession("gerente").user });
  expect(await screen.findByRole("button", { name: "Aprovar pagamento" })).toBeVisible();
});
it.each([false, true])("0.6.4: cancelamento depende de quem lançou, criador=%s", async (creator) => {
  const raw = db().titles.find((t) => t.id === cid(1042))!;
  raw.meta!.reviewed = { userId: admin().user.id, name: admin().user.name, at: "2026-11-14T15:00:00Z" };
  if (creator) raw.meta!.created = raw.meta!.reviewed;
  const f = api();
  const cancel = vi.spyOn(f, "cancelTitle");
  vi.spyOn(financeData, "createFinanceData").mockReturnValue(f);
  mount(<TitleDetailPage id={raw.id} />);
  await screen.findByText(raw.meta!.description);
  expect(screen.queryByRole("button", { name: "Aprovar pagamento" })).not.toBeInTheDocument();
  if (creator) expect(screen.getByRole("button", { name: "Excluir" })).toHaveAttribute("aria-disabled", "true");
  else {
    await userEvent.click(screen.getByRole("button", { name: "Excluir" }));
    change("Motivo", "Lançamento duplicado");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
    await waitFor(() =>
      expect(cancel).toHaveBeenCalledWith(raw.id, expect.objectContaining({ reason: "Lançamento duplicado" })),
    );
    expect(await screen.findByRole("heading", { name: "Cancelado" })).toBeVisible();
  }
});

const limitWarning =
  "Este valor passa do limite livre ou autorizado. Solicite autorização no detalhe do título antes de confirmar a baixa.";
async function mountSettlement(id: string) {
  const f = createFinanceMock(fin());
  const title = C.FinanceTitleListItemSchema.parse(await f.title(id));
  const loadTitle = vi.spyOn(f, "title");
  vi.spyOn(financeData, "createFinanceData").mockReturnValue(f);
  mount(
    <SettlementForm
      titles={[title]}
      options={{ accounts: (await f.accounts({})).items, categories: [], acquirers: [], companies: [], suppliers: [] }}
      onDone={vi.fn()}
    />,
    fin(),
  );
  await screen.findByLabelText("Juros · linha 1");
  expect(loadTitle).toHaveBeenCalledExactlyOnceWith(id);
  return loadTitle;
}
it.each([false, true])("0.6.5: aviso soma juros do detalhe, baixa estornada=%s", async (reversed) => {
  const id = cid(1043);
  await api().authorizeTitleCharges(id, { version: 1, amount: "5.00", reason: "Encargos combinados" });
  const first = await createFinanceMock(fin()).createSettlement({
    accountId: cid(200),
    settledOn: "2026-11-14",
    lines: [{ titleId: id, principal: "60.00", interest: "2.00" }],
  });
  if (reversed) await api().reverseSettlement(first.lines[0]!.id, { reason: "Baixa lançada por engano" });
  const loadTitle = await mountSettlement(id);
  change("Principal · linha 1", "10,00");
  change("Juros · linha 1", "3,00");
  expect(screen.queryByText(limitWarning)).not.toBeInTheDocument();
  change("Juros · linha 1", "3,01");
  if (reversed) expect(screen.queryByText(limitWarning)).not.toBeInTheDocument();
  else expect(screen.getByText(limitWarning)).toBeVisible();
  expect(screen.getByText(/Já usado no teto nas baixas anteriores não estornadas/)).toHaveTextContent(
    reversed ? "R$ 0,00" : "R$ 2,00",
  );
  expect(loadTitle).toHaveBeenCalledTimes(1);
});
it.each(["receivable", "payable"] as const)(
  "0.6.5: resumo e aviso de desconto de %s usam o título inteiro",
  async (direction) => {
    const title = newTitle(db(), fin(), {
      unitId: fin().activeUnitId!,
      direction,
      origin: "manual",
      status: "approved",
      amount: "200.00",
      description: "Título sintético para teto somado",
      counterparty: { kind: "other", id: null, name: "Contraparte sintética" },
    });
    await createFinanceMock(fin()).createSettlement({
      accountId: cid(200),
      settledOn: "2026-11-14",
      lines: [{ titleId: title.id, principal: "100.00", discount: "5.00" }],
    });
    await api().authorizeTitleCharges(title.id, {
      version: (await api().title(title.id)).version,
      amount: "7.50",
      reason: "Limite total combinado",
    });
    await mountSettlement(title.id);
    change("Principal · linha 1", "50,00");
    change("Desconto · linha 1", "2,50");
    expect(screen.queryByText(limitWarning)).not.toBeInTheDocument();
    change("Desconto · linha 1", "2,51");
    expect(screen.getByText(limitWarning)).toBeVisible();
    const summary = screen.getByText(
      direction === "payable" ? /Desconto livre até/ : /Desconto e retenções livres até/,
    );
    expect(summary).toHaveTextContent("R$ 7,50 (5% do principal");
    expect(summary).toHaveTextContent("autorizado R$ 7,50");
    if (direction === "payable") {
      expect(summary).toHaveTextContent("Juros e multa precisam de autorização");
      expect(summary).toHaveTextContent("o desconto inteiro soma-se aos juros e à multa no teto");
    }
  },
);
it("0.6.5: aviso de alteração do valor só aparece em aberto enquanto aguarda aprovação", async () => {
  const id = cid(1042);
  db().titles.find((t) => t.id === id)!.status = "to_review";
  const changed = await api().updateTitle(id, { version: 1, amount: "100.00" });
  const message = "Você alterou o valor deste título. Outra pessoa deve aprovar.";
  let view = mount(<TitleDetailPage id={id} />);
  await screen.findByRole("button", { name: "Conferir título" });
  expect(screen.queryByText(message)).not.toBeInTheDocument();
  view.unmount();
  const reviewed = await createFinanceMock(fin()).reviewTitle(id, { version: changed.version });
  expect(reviewed).toMatchObject({ status: "open", approvalRequired: true });
  view = mount(<TitleDetailPage id={id} />);
  expect(await screen.findByText(message)).toBeVisible();
  view.unmount();
  const approver = { ...admin(), user: getMockSession("gerente").user };
  const approved = await createFinanceMock(approver).approveTitle(id, { version: reviewed.version });
  expect(approved.status).toBe("approved");
  mount(<TitleDetailPage id={id} />);
  await screen.findByRole("button", { name: "Baixar título" });
  expect(screen.queryByText(message)).not.toBeInTheDocument();
});
