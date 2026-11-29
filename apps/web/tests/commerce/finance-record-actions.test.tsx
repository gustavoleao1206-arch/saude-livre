import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { AccountsPage } from "@/features/finance/accounts";
import { StatementPage } from "@/features/finance/statement";
import { CategoriesPage } from "@/features/finance/categories";
import { AcquirersPage } from "@/features/finance/acquirers";
import { FinanceSettingsPage } from "@/features/finance/settings";
import { OpeningsPage } from "@/features/finance/openings";
import { TitlesPage, TitleDetailPage } from "@/features/finance/titles";
import { RecurringPage, RecurringDetailPage } from "@/features/finance/recurring";
import { BatchPage } from "@/features/finance/settlements";
import * as financeData from "@/features/finance/data";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { getCommerceStore } from "@/mocks/commerce/store";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
import { admin, cid, reset } from "./fixtures";
vi.mock("next/navigation", () => ({ usePathname: () => "/financeiro", useRouter: () => ({ push: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
});
const db = () => getCommerceStore(admin());
const page = <T,>(item: T) => ({ items: [item], nextCursor: null });
function mount(node: ReactNode, api: ReturnType<typeof createFinanceMock>, session = admin()) {
  vi.spyOn(financeData, "createFinanceData").mockReturnValue(api);
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
function denied(permission: C.PermissionCode) {
  const s = admin();
  s.permissions = s.permissions.filter((p) => p !== permission);
  s.networkPermissions = s.networkPermissions.filter((p) => p !== permission);
  return s;
}
async function menu(label?: string) {
  await userEvent.click(
    label
      ? await screen.findByRole("button", { name: `Ações: ${label}` })
      : (await screen.findAllByRole("button", { name: /^Ações:/ }))[0]!,
  );
}
async function remove(reason?: string) {
  const dialog = await screen.findByRole("dialog");
  if (reason) {
    expect(within(dialog).getByRole("button", { name: "Confirmar exclusão" })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Motivo"), { target: { value: reason } });
  } else expect(within(dialog).queryByLabelText("Motivo")).not.toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("button", { name: "Confirmar exclusão" }));
}
async function save(label: string) {
  const d = within(screen.getByRole("dialog"));
  await userEvent.click(d.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(d.getByRole("button", { name: label }));
}
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
function blocked(label: string, reason: string, detail = false) {
  const item = screen.getByRole(detail ? "button" : "menuitem", { name: label });
  expect(item).toHaveAttribute("aria-disabled", "true");
  expect(item).toHaveAccessibleDescription(reason);
  return item;
}
it.each([false, true])("conta: altera e inativa com versão, detalhe=%s", async (detail) => {
  const api = createFinanceMock(admin());
  const a = await api.account(cid(200));
  vi.spyOn(api, "accounts").mockResolvedValue(page(a));
  const update = vi.spyOn(api, "updateAccount").mockResolvedValue(a);
  const deactivate = vi.spyOn(api, "deactivateAccount").mockResolvedValue(a);
  mount(detail ? <StatementPage id={a.id} /> : <AccountsPage />, api);
  if (!detail) await menu(a.name);
  await userEvent.click(await screen.findByRole(detail ? "button" : "menuitem", { name: "Alterar" }));
  expect(screen.getByText(/Tipo, CNPJ e unidade são fixos/)).toBeVisible();
  change("Nome da conta", "Banco sintético alterado");
  await save("Salvar conta");
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      a.id,
      expect.objectContaining({ name: "Banco sintético alterado", version: a.version }),
    ),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  if (!detail) await menu(a.name);
  await userEvent.click(screen.getByRole(detail ? "button" : "menuitem", { name: "Excluir" }));
  expect(await screen.findByRole("dialog", { name: "Excluir esta conta?" })).toHaveTextContent(
    "Ela sai das listas e continua no histórico. Você pode reativá-la depois.",
  );
  await remove();
  await waitFor(() => expect(deactivate).toHaveBeenCalledExactlyOnceWith(a.id, { version: a.version }));
});
it.each(["transit", "permission", "inactive"])("conta explica bloqueio %s", async (kind) => {
  const api = createFinanceMock(admin());
  const a = await api.account(cid(200));
  if (kind === "transit") a.kind = "transit";
  if (kind === "inactive") a.status = "inactive";
  vi.spyOn(api, "accounts").mockResolvedValue(page(a));
  mount(<AccountsPage />, api, kind === "permission" ? denied("finance.settings.manage") : admin());
  await menu(a.name);
  const reason =
    kind === "transit"
      ? "Conta de trânsito: gerida pelo sistema."
      : kind === "permission"
        ? "Sem permissão de rede para gerir contas."
        : "Conta já inativa: use Reativar.";
  blocked("Excluir", reason);
  if (kind !== "inactive") blocked("Alterar", reason);
  else {
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: `Reativar ${a.name}` })).toBeVisible();
  }
});
it.each(["category", "acquirer"])("%s: altera dados e inativa com versão", async (kind) => {
  const api = createFinanceMock(admin());
  const category = { ...(await api.categories({})).items[0]!, systemKey: null };
  const acquirer = (await api.acquirers()).items[0]!;
  const item = kind === "category" ? category : acquirer;
  const noun = kind === "category" ? "categoria" : "adquirente";
  vi.spyOn(api, "categories").mockResolvedValue(page(category));
  vi.spyOn(api, "acquirers").mockResolvedValue(page(acquirer));
  const update =
    kind === "category"
      ? vi.spyOn(api, "updateCategory").mockResolvedValue(category)
      : vi.spyOn(api, "updateAcquirer").mockResolvedValue(acquirer);
  const deactivate =
    kind === "category"
      ? vi.spyOn(api, "deactivateCategory").mockResolvedValue(category)
      : vi.spyOn(api, "deactivateAcquirer").mockResolvedValue(acquirer);
  mount(kind === "category" ? <CategoriesPage /> : <AcquirersPage />, api);
  await menu(item.name);
  await userEvent.click(screen.getByRole("menuitem", { name: "Alterar" }));
  await screen.findByLabelText(`Nome da ${noun}`);
  change(`Nome da ${noun}`, "Registro sintético alterado");
  await save(`Salvar ${noun}`);
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      item.id,
      expect.objectContaining({ name: "Registro sintético alterado", version: item.version }),
    ),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await menu(item.name);
  await userEvent.click(screen.getByRole("menuitem", { name: "Excluir" }));
  expect(await screen.findByRole("dialog", { name: `Excluir esta ${noun}?` })).toHaveAccessibleDescription(
    "Ela sai das listas e continua no histórico. Você pode reativá-la depois.",
  );
  await remove();
  await waitFor(() => expect(deactivate).toHaveBeenCalledExactlyOnceWith(item.id, { version: item.version }));
});
it.each(["system", "permission", "inactive"])("categoria explica bloqueio %s", async (kind) => {
  const api = createFinanceMock(admin());
  const c = { ...(await api.categories({})).items[0]! };
  if (kind !== "system") c.systemKey = null;
  if (kind === "inactive") c.status = "inactive";
  vi.spyOn(api, "categories").mockResolvedValue(page(c));
  mount(<CategoriesPage />, api, kind === "permission" ? denied("finance.settings.manage") : admin());
  await menu(c.name);
  const reason =
    kind === "system"
      ? "Categoria do sistema: não se altera nem se exclui."
      : kind === "permission"
        ? "Sem permissão de rede para gerir categorias."
        : "Registro já inativo: use Reativar.";
  blocked("Excluir", reason);
  if (kind !== "inactive") blocked("Alterar", reason);
});
it.each([false, true])("adquirente: falta de gestão e inativa, inativa=%s", async (inactive) => {
  const api = createFinanceMock(admin());
  const a = (await api.acquirers()).items[0]!;
  if (inactive) a.status = "inactive";
  vi.spyOn(api, "acquirers").mockResolvedValue(page(a));
  mount(<AcquirersPage />, api, inactive ? admin() : denied("finance.settings.manage"));
  await menu(a.name);
  blocked("Excluir", inactive ? "Registro já inativo: use Reativar." : "Sem permissão de rede para gerir adquirentes.");
  if (!inactive) blocked("Alterar", "Sem permissão de rede para gerir adquirentes.");
});
it("Alterar taxa inclui regra nova e preserva o histórico", async () => {
  const api = createFinanceMock(admin());
  const a = (await api.acquirers()).items[0]!;
  vi.spyOn(api, "acquirers").mockResolvedValue(page(a));
  const create = vi.spyOn(api, "createFeeRule").mockResolvedValue(a);
  mount(<AcquirersPage />, api);
  await userEvent.click((await screen.findAllByRole("button", { name: /^Ações: Taxa de/ }))[0]!);
  expect(screen.queryByRole("menuitem", { name: "Excluir" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("menuitem", { name: "Alterar" }));
  expect(await screen.findByRole("dialog", { name: `Nova taxa de ${a.name}` })).toHaveTextContent(
    "Regras são acrescentadas ao histórico.",
  );
  change("Taxa (%)", "2,50");
  await userEvent.click(screen.getByRole("button", { name: "Vigência imediata" }));
  await save("Cadastrar regra de taxa");
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith(a.id, expect.objectContaining({ feePercent: "2.50", mode: "credit" })),
  );
});
it.each([false, true])("configuração: Alterar respeita gestão, negada=%s", async (noPermission) => {
  const api = createFinanceMock(admin());
  const r = await api.unitSettings(admin().activeUnitId!);
  const update = vi.spyOn(api, "updateUnitSettings").mockResolvedValue(r);
  mount(<FinanceSettingsPage />, api, noPermission ? denied("finance.settings.manage") : admin());
  await screen.findByRole("button", { name: "Alterar" });
  expect(screen.queryByRole("button", { name: "Excluir" })).not.toBeInTheDocument();
  if (noPermission) {
    blocked("Alterar", "Gerir estas configurações exige permissão de rede.", true);
    return;
  }
  await userEvent.click(screen.getByRole("button", { name: "Alterar" }));
  change("Tolerância do fechamento do caixa", "2,00");
  await save("Salvar configurações financeiras");
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      r.unitId,
      expect.objectContaining({ version: r.version, cashTolerance: "2.00" }),
    ),
  );
});
async function model(api: ReturnType<typeof createFinanceMock>) {
  return api.createRecurringPayable({
    unitId: admin().activeUnitId!,
    counterparty: { kind: "other", name: "Contraparte sintética" },
    categoryId: cid(407),
    description: "Modelo sintético",
    amount: "10",
    firstDueOn: "2026-12-01",
  });
}
it.each(["draft", "pending_approval", "active"] as const)(
  "despesa fixa %s: menu altera e exclui pelo efeito correto",
  async (status) => {
    const api = createFinanceMock(admin());
    const r = { ...(await model(api)), status };
    vi.spyOn(api, "recurringPayables").mockResolvedValue(page(r));
    const update = vi.spyOn(api, "updateRecurringPayable").mockResolvedValue(r);
    const cancel = vi.spyOn(api, "cancelRecurringPayable").mockResolvedValue(r);
    const end = vi.spyOn(api, "endRecurringPayable").mockResolvedValue(r);
    mount(<RecurringPage />, api);
    await menu(r.description);
    await waitFor(() =>
      expect(screen.getByRole("menuitem", { name: "Alterar" })).toHaveAttribute("aria-disabled", "false"),
    );
    await userEvent.click(screen.getByRole("menuitem", { name: "Alterar" }));
    if (status === "active") expect(screen.getByText(/A alteração volta o modelo para a aprovação/)).toBeVisible();
    change("Descrição", "Modelo revisado");
    await save("Salvar modelo");
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        r.id,
        expect.objectContaining({ version: r.version, description: "Modelo revisado" }),
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await menu(r.description);
    await userEvent.click(screen.getByRole("menuitem", { name: "Excluir" }));
    const dialog = await screen.findByRole("dialog", { name: "Excluir esta despesa fixa?" });
    expect(dialog).toHaveTextContent(
      status === "active"
        ? "Ela deixa de gerar títulos a partir do próximo mês; os já gerados continuam."
        : status === "draft"
          ? "Esta ação não pode ser desfeita."
          : "O modelo será cancelado e não gerará títulos.",
    );
    await remove("Modelo duplicado");
    await waitFor(() =>
      expect(status === "active" ? end : cancel).toHaveBeenCalledExactlyOnceWith(r.id, {
        version: r.version,
        reason: "Modelo duplicado",
      }),
    );
    expect(status === "active" ? cancel : end).not.toHaveBeenCalled();
  },
);
it.each(["ended", "cancelled", "permission"])("despesa fixa: bloqueio %s no detalhe", async (kind) => {
  const api = createFinanceMock(admin());
  const r = await model(api);
  if (kind !== "permission") r.status = kind as C.FinanceRecurringStatus;
  vi.spyOn(api, "recurringPayable").mockResolvedValue(r);
  mount(<RecurringDetailPage id={r.id} />, api, kind === "permission" ? denied("finance.write") : admin());
  await screen.findByRole("button", { name: "Alterar" });
  for (const action of ["Alterar", "Excluir"])
    blocked(
      action,
      kind === "permission"
        ? "Sem permissão para alterar despesas fixas nesta unidade."
        : "Despesa fixa encerrada ou cancelada: não pode ser alterada nem excluída.",
      true,
    );
});
it.each(["payable", "receivable"] as const)(
  "título %s: lista carrega autoria só ao abrir, altera e cancela",
  async (direction) => {
    const api = createFinanceMock(admin());
    const t = {
      ...(await api.title(cid(1042))),
      direction,
      origin: "manual" as const,
      status: "to_review" as const,
      created: { userId: cid(9998), name: "Outra pessoa", at: "2026-11-14T12:00:00Z" },
    };
    vi.spyOn(api, "titles").mockResolvedValue(page(C.FinanceTitleListItemSchema.parse(t)));
    const detail = vi.spyOn(api, "title").mockResolvedValue(t);
    const update = vi.spyOn(api, "updateTitle").mockResolvedValue(t);
    const cancel = vi.spyOn(api, "cancelTitle").mockResolvedValue(t);
    mount(<TitlesPage direction={direction} />, api);
    await screen.findByRole("button", { name: `Ações: ${t.description}` });
    expect(detail).not.toHaveBeenCalled();
    await menu(t.description);
    await waitFor(() =>
      expect(screen.getByRole("menuitem", { name: "Alterar" })).toHaveAttribute("aria-disabled", "false"),
    );
    await userEvent.click(screen.getByRole("menuitem", { name: "Alterar" }));
    change("Descrição", "Título revisado");
    change("Valor", "123,00");
    await save("Salvar título");
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        t.id,
        expect.objectContaining({ version: t.version, amount: "123.00", description: "Título revisado" }),
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await menu(t.description);
    await userEvent.click(screen.getByRole("menuitem", { name: "Excluir" }));
    expect(await screen.findByRole("dialog", { name: "Excluir este título?" })).toHaveTextContent(
      "O título será cancelado com o motivo e continua no histórico.",
    );
    await remove("Lançamento duplicado");
    await waitFor(() =>
      expect(cancel).toHaveBeenCalledExactlyOnceWith(t.id, { version: t.version, reason: "Lançamento duplicado" }),
    );
  },
);
it.each(["stock_receipt", "sale_invoice", "counter_pix", "refund"] as const)(
  "título de %s explica a origem nas duas ações",
  async (origin) => {
    const api = createFinanceMock(admin());
    const t = { ...(await api.title(cid(1042))), origin };
    vi.spyOn(api, "title").mockResolvedValue(t);
    mount(<TitleDetailPage id={t.id} />, api);
    await screen.findByRole("button", { name: "Alterar" });
    for (const action of ["Alterar", "Excluir"])
      blocked(action, `Título gerado por ${C.FINANCE_TITLE_ORIGIN_LABELS[origin]}: altere na origem.`, true);
  },
);
it.each(["own", "permission", "cancelled", "settled"])("título: cancelamento bloqueado por %s", async (kind) => {
  const api = createFinanceMock(admin());
  const t = await api.title(
    kind === "settled" ? db().batches.find((b) => b.id === cid(1030))!.lines[0]!.titleId : cid(1042),
  );
  t.origin = "manual";
  if (kind === "own") t.created = { userId: admin().user.id, name: "Autor sintético", at: "2026-11-14T12:00:00Z" };
  if (kind === "cancelled") t.status = "cancelled";
  vi.spyOn(api, "title").mockResolvedValue(t);
  mount(<TitleDetailPage id={t.id} />, api, kind === "permission" ? denied("finance.approve") : admin());
  await screen.findByRole("button", { name: "Excluir" });
  blocked(
    "Excluir",
    {
      own: "Quem criou o título não cancela: peça a outra pessoa.",
      permission: "Sem permissão de rede para cancelar títulos.",
      cancelled: "A situação do título não permite cancelamento.",
      settled: "Título com baixa: estorne a baixa em Baixas.",
    }[kind]!,
    true,
  );
  if (kind === "settled")
    expect(screen.getByRole("link", { name: "Ver baixa" })).toHaveAttribute(
      "href",
      `/financeiro/baixas/${t.settlements[0]!.batchId}`,
    );
});
it("título aberto mantém valor somente leitura e explica o bloqueio", async () => {
  const api = createFinanceMock(admin());
  const t = await api.title(cid(1042));
  mount(<TitleDetailPage id={t.id} />, api);
  const edit = await screen.findByRole("button", { name: "Alterar" });
  await waitFor(() => expect(edit).toHaveAttribute("aria-disabled", "false"));
  await userEvent.click(edit);
  expect(screen.getByLabelText("Valor")).toHaveAttribute("readonly");
  expect(screen.getByText("O valor só muda enquanto o título está a conferir.")).toBeVisible();
});
it.each(["allowed", "own", "permission", "reversed"])("baixa por linha: %s", async (kind) => {
  const api = createFinanceMock(admin());
  const batch = await api.settlement(cid(1030));
  if (kind === "own") batch.recorded.userId = admin().user.id;
  if (kind === "reversed") batch.lines[0]!.reversed = { ...batch.recorded, reason: "Duplicada" };
  vi.spyOn(api, "settlement").mockResolvedValue(batch);
  const reverse = vi.spyOn(api, "reverseSettlement").mockResolvedValue(batch);
  mount(<BatchPage id={batch.id} />, api, kind === "permission" ? denied("finance.approve") : admin());
  await menu();
  expect(screen.queryByRole("menuitem", { name: "Alterar" })).not.toBeInTheDocument();
  if (kind !== "allowed") {
    blocked(
      "Excluir",
      kind === "own"
        ? "Quem registrou a baixa não estorna: peça a outra pessoa."
        : kind === "permission"
          ? "Sem permissão de rede para estornar baixas."
          : "Baixa já estornada.",
    );
    return;
  }
  await userEvent.click(screen.getByRole("menuitem", { name: "Excluir" }));
  expect(await screen.findByRole("dialog", { name: "Excluir esta baixa?" })).toHaveAccessibleDescription(
    "Será lançado um estorno com o motivo; o título volta a ficar em aberto.",
  );
  await remove("Baixa duplicada");
  await waitFor(() =>
    expect(reverse).toHaveBeenCalledExactlyOnceWith(batch.lines[0]!.id, { reason: "Baixa duplicada" }),
  );
});
it.each(["allowed", "own", "permission", "decided"])("saldo inicial: %s", async (kind) => {
  const api = createFinanceMock(admin());
  const account = await api.createAccount({
    kind: "cash_register",
    name: "Caixa sintético",
    unitId: admin().activeUnitId!,
    legalEntityId: admin().units[0]!.legalEntityId,
  });
  const r = await api.requestOpening({ accountId: account.id, amount: "10", note: "Implantação" });
  if (kind !== "own") r.requested.userId = cid(9998);
  if (kind === "decided") r.status = "rejected";
  vi.spyOn(api, "openings").mockResolvedValue(page(r));
  const reject = vi.spyOn(api, "rejectOpening").mockResolvedValue(r);
  mount(<OpeningsPage />, api, kind === "permission" ? denied("finance.approve") : admin());
  await menu();
  expect(screen.queryByRole("menuitem", { name: "Alterar" })).not.toBeInTheDocument();
  if (kind !== "allowed") {
    blocked(
      "Excluir",
      kind === "own"
        ? "Você pediu este saldo; outra pessoa deve decidir."
        : kind === "permission"
          ? "Sem permissão de rede para decidir o saldo inicial."
          : "Este pedido já foi decidido.",
    );
    return;
  }
  await userEvent.click(screen.getByRole("menuitem", { name: "Excluir" }));
  expect(await screen.findByRole("dialog", { name: "Excluir este pedido de saldo inicial?" })).toHaveTextContent(
    "O pedido será rejeitado com o motivo e continua no histórico. Nenhum saldo será lançado.",
  );
  await remove("Pedido duplicado");
  await waitFor(() => expect(reject).toHaveBeenCalledExactlyOnceWith(r.id, { reason: "Pedido duplicado" }));
});
it("erro da fachada mantém exclusão aberta com o motivo", async () => {
  const api = createFinanceMock(admin());
  const c = { ...(await api.categories({})).items[0]!, systemKey: null };
  vi.spyOn(api, "categories").mockResolvedValue(page(c));
  vi.spyOn(api, "deactivateCategory").mockRejectedValue(
    new ProblemError(problemFromCode("finance.invalid_transition")),
  );
  mount(<CategoriesPage />, api);
  await menu(c.name);
  await userEvent.click(screen.getByRole("menuitem", { name: "Excluir" }));
  await remove();
  expect(await screen.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("finance.invalid_transition").message);
  expect(screen.getByRole("dialog")).toBeVisible();
});
it("título sem escrita mostra Alterar desabilitado na lista", async () => {
  const api = createFinanceMock(admin());
  const t = await api.title(cid(1042));
  vi.spyOn(api, "titles").mockResolvedValue(page(C.FinanceTitleListItemSchema.parse(t)));
  mount(<TitlesPage direction="payable" />, api, denied("finance.write"));
  await menu(t.description);
  blocked("Alterar", "Sem permissão para alterar títulos nesta unidade.");
});
it.each(["refund", "writtenOff", "own", "permission", "reversed"])(
  "histórico de baixas explica bloqueio %s",
  async (kind) => {
    const api = createFinanceMock(admin());
    const t = await api.title(db().batches.find((b) => b.id === cid(1030))!.lines[0]!.titleId);
    const line = t.settlements[0]!;
    if (kind === "refund") t.origin = "refund";
    if (kind === "writtenOff") t.writtenOff = { ...line.recorded, amount: "10.00", reason: "Abatimento sintético" };
    if (kind === "own") line.recorded.userId = admin().user.id;
    if (kind === "reversed") line.reversed = { ...line.recorded, reason: "Duplicada" };
    vi.spyOn(api, "title").mockResolvedValue(t);
    mount(<TitleDetailPage id={t.id} />, api, kind === "permission" ? denied("finance.approve") : admin());
    await userEvent.click(
      within(await screen.findByRole("table", { name: "Baixas do título" })).getByRole("button", { name: /^Ações:/ }),
    );
    blocked(
      "Excluir",
      {
        refund: "Devolução já paga: não se estorna.",
        writtenOff: "Título com saldo abatido: não se estorna.",
        own: "Quem registrou a baixa não estorna: peça a outra pessoa.",
        permission: "Sem permissão de rede para estornar baixas.",
        reversed: "Baixa já estornada.",
      }[kind]!,
    );
  },
);
it("taxa sem gestão mostra motivo em Alterar", async () => {
  const api = createFinanceMock(admin());
  mount(<AcquirersPage />, api, denied("finance.settings.manage"));
  await userEvent.click((await screen.findAllByRole("button", { name: /^Ações: Taxa de/ }))[0]!);
  blocked("Alterar", "Sem permissão de rede para gerir adquirentes.");
});
it("lista de títulos explica erro de leitura e permite nova tentativa ao reabrir o menu", async () => {
  const api = createFinanceMock(admin());
  const t = await api.title(cid(1042));
  vi.spyOn(api, "titles").mockResolvedValue(page(C.FinanceTitleListItemSchema.parse(t)));
  const detail = vi
    .spyOn(api, "title")
    .mockRejectedValueOnce(new ProblemError(problemFromCode("resource.not_found")))
    .mockResolvedValue(t);
  mount(<TitlesPage direction="payable" />, api);
  await menu(t.description);
  await waitFor(() => blocked("Excluir", "Não foi possível carregar o título. Abra o menu novamente para tentar."));
  await userEvent.keyboard("{Escape}");
  await menu(t.description);
  await waitFor(() =>
    expect(screen.getByRole("menuitem", { name: "Excluir" })).toHaveAttribute("aria-disabled", "false"),
  );
  expect(detail).toHaveBeenCalledTimes(2);
});
