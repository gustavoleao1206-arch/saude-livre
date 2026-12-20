import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { TransfersPage } from "@/features/finance/transfers";
import { PricesPage } from "@/features/sales/prices";
import * as financeData from "@/features/finance/data";
import * as salesData from "@/features/sales/data";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { createSalesMock } from "@/mocks/commerce/sales";
import { getCommerceStore } from "@/mocks/commerce/store";
import { installBrowserMocks } from "../browser-mocks";
import { admin, cid, reset } from "./fixtures";
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/financeiro",
  useRouter: () => ({ push: vi.fn() }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-14T15:00:00Z"));
});
function transfer(extra: Partial<C.FinanceTransfer> = {}) {
  return { ...structuredClone(getCommerceStore(admin()).financeTransfers[0]!), ...extra };
}
function mountTransfer(t: C.FinanceTransfer, session = admin(), error?: C.ProblemCode) {
  const api = createFinanceMock(session);
  const list = vi.spyOn(api, "transfers").mockResolvedValue({ items: [t], nextCursor: null });
  const reverse = vi.spyOn(api, "reverseTransfer").mockImplementation(async (_id, input) => {
    if (error) throw new ProblemError(problemFromCode(error));
    t.status = "reversed";
    t.reversed = { ...t.recorded, name: "Gestão exemplo", userId: session.user.id, reason: input.reason };
    return t;
  });
  vi.spyOn(financeData, "createFinanceData").mockReturnValue(api);
  render(
    <SessionProvider session={session}>
      <TransfersPage />
    </SessionProvider>,
  );
  return { list, reverse };
}
async function action() {
  await userEvent.click((await screen.findAllByRole("button", { name: /^Ações:/ }))[0]!);
  return screen.getByRole("menuitem", { name: "Excluir" });
}
it.each([
  ["transfer", "done"],
  ["deposit", "in_transit"],
  ["deposit", "done"],
] as const)("permite estornar %s %s, recarrega e mostra carimbo e selo", async (kind, status) => {
  const t = transfer({
    kind,
    status,
    recorded: { userId: cid(9900), name: "Autor exemplo", at: "2026-11-14T12:00:00Z" },
    received: null,
  });
  const { reverse, list } = mountTransfer(t);
  const item = await action();
  await waitFor(() => expect(item).toHaveAttribute("aria-disabled", "false"));
  expect(screen.queryByRole("menuitem", { name: "Alterar" })).not.toBeInTheDocument();
  await userEvent.click(item);
  expect(await screen.findByRole("dialog", { name: "Excluir esta transferência?" })).toBeVisible();
  await userEvent.type(screen.getByRole("textbox", { name: "Motivo" }), "Conta incorreta");
  await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  await waitFor(() => expect(reverse).toHaveBeenCalledExactlyOnceWith(t.id, { reason: "Conta incorreta" }));
  expect(await screen.findByText("Estornada", { exact: true })).toBeVisible();
  expect(screen.getByText(/Estornada por Gestão exemplo em/)).toBeVisible();
  expect(screen.getByText("Motivo: Conta incorreta")).toBeVisible();
  expect(list.mock.calls.length).toBeGreaterThan(1);
  expect(screen.getByRole("option", { name: "Estornadas" })).toBeInTheDocument();
});
it.each(["reversed", "recorded", "received", "permission"])("explica o bloqueio de estorno: %s", async (caseName) => {
  const session = admin();
  const t = transfer({ recorded: { userId: cid(9900), name: "Autor exemplo", at: "2026-11-14T12:00:00Z" } });
  let reason = "";
  if (caseName === "reversed") {
    t.status = "reversed";
    reason = "Transferência já estornada.";
  }
  if (caseName === "recorded" || caseName === "received") {
    t[caseName] = { ...t.recorded, userId: session.user.id };
    reason = "Quem registrou ou confirmou não estorna: peça a outra pessoa.";
  }
  if (caseName === "permission") {
    session.permissions = session.permissions.filter((p) => p !== "finance.approve");
    session.networkPermissions = session.networkPermissions.filter((p) => p !== "finance.approve");
    reason = "Sem permissão para estornar transferências.";
  }
  const { reverse } = mountTransfer(t, session);
  const item = await action();
  expect(item).toHaveAttribute("aria-disabled", "true");
  expect(item).toHaveAccessibleDescription(reason);
  await userEvent.click(item);
  expect(reverse).not.toHaveBeenCalled();
});
it.each(["finance.insufficient_balance", "finance.self_approval", "finance.invalid_transition"] as const)(
  "erro %s fica no diálogo e recarrega lista",
  async (error) => {
    const t = transfer({ recorded: { userId: cid(9900), name: "Autor exemplo", at: "2026-11-14T12:00:00Z" } });
    const { list } = mountTransfer(t, admin(), error);
    const item = await action();
    await waitFor(() => expect(item).toHaveAttribute("aria-disabled", "false"));
    await userEvent.click(item);
    await userEvent.type(await screen.findByRole("textbox", { name: "Motivo" }), "Conta incorreta");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
    const alert = await screen.findByRole("alert");
    if (error === "finance.insufficient_balance")
      expect(alert).toHaveTextContent("O estorno deixaria a conta de destino sem saldo (o cofre não fica negativo).");
    expect(screen.getByRole("dialog")).toContainElement(alert);
    expect(list.mock.calls.length).toBeGreaterThan(1);
  },
);
async function prices(session = admin()) {
  const api = createSalesMock(admin());
  const entry = await api.createPrice({
    itemKind: "service",
    itemId: cid(500),
    unitId: null,
    price: "123",
    validFrom: "2026-12-01T15:00:00.000Z",
  });
  const cancel = vi.spyOn(api, "cancelPrice"),
    create = vi.spyOn(api, "createPrice"),
    history = vi.spyOn(api, "priceHistory");
  vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
  render(
    <SessionProvider session={session}>
      <PricesPage />
    </SessionProvider>,
  );
  const name = getCommerceStore(admin()).services.find((s) => s.id === cid(500))!.name;
  await userEvent.click(await screen.findByRole("button", { name: `Histórico de ${name}` }));
  const menu = (await screen.findAllByRole("button", { name: /^Ações:/ }))[0]!;
  return { entry, cancel, create, history, menu };
}
it("cancela preço futuro sem motivo, conserva histórico e devolve foco", async () => {
  const { entry, cancel, menu } = await prices();
  await userEvent.click(menu);
  await userEvent.click(screen.getByRole("menuitem", { name: "Excluir" }));
  expect(await screen.findByRole("dialog", { name: "Excluir este preço agendado?" })).toHaveAccessibleDescription(
    "Ele não entra em vigor e fica no histórico como cancelado.",
  );
  expect(screen.queryByRole("textbox", { name: "Motivo" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  expect(await screen.findByText("Cancelado", { exact: true })).toBeVisible();
  expect(cancel).toHaveBeenCalledExactlyOnceWith(entry.id);
  expect(screen.getByText(/Cancelado por .* em/)).toBeVisible();
  await waitFor(() => expect(screen.getAllByRole("button", { name: /^Ações:/ })[0]).toHaveFocus());
  await userEvent.click(screen.getAllByRole("button", { name: /^Ações:/ })[0]!);
  expect(screen.getByRole("menuitem", { name: "Excluir" })).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByRole("menuitem", { name: "Excluir" })).toHaveAccessibleDescription("Preço já cancelado.");
});
it("preço em vigor explica por que Excluir está bloqueado", async () => {
  const { menu } = await prices();
  // O registro vigente já veio na mesma página de histórico.
  const buttons = screen.getAllByRole("button", { name: /^Ações:/ });
  await userEvent.click(buttons[1]!);
  expect(screen.getByRole("menuitem", { name: "Excluir" })).toHaveAccessibleDescription(
    "Preço em vigor: para trocá-lo, cadastre um preço novo.",
  );
  expect(screen.getByRole("menuitem", { name: "Excluir" })).toHaveAttribute("aria-disabled", "true");
  await userEvent.keyboard("{Escape}");
  expect(menu).toBeInTheDocument();
});
it("Alterar abre formulário de inclusão com item e origem da entrada", async () => {
  const { menu, create } = await prices();
  await userEvent.click(menu);
  await userEvent.click(screen.getByRole("menuitem", { name: "Alterar" }));
  expect(await screen.findByRole("dialog", { name: "Novo preço" })).toBeVisible();
  expect(
    screen.getByText("Alterar cria um preço novo, com a vigência que você escolher; o atual continua no histórico."),
  ).toBeVisible();
  expect(await screen.findByRole("combobox", { name: "Item" })).toHaveValue(cid(500));
  expect(screen.getByRole("combobox", { name: "Origem do preço" })).toHaveValue("network");
  expect(create).not.toHaveBeenCalled();
});
it("sem gestão da rede mantém as duas ações visíveis e desabilitadas", async () => {
  const session = admin();
  session.networkPermissions = session.networkPermissions.filter((p) => p !== "sales.prices.manage");
  const { menu, cancel } = await prices(session);
  await userEvent.click(menu);
  for (const label of ["Alterar", "Excluir"]) {
    const item = screen.getByRole("menuitem", { name: label });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveAccessibleDescription("Só a gestão da rede altera a tabela de preços.");
  }
  expect(cancel).not.toHaveBeenCalled();
});
it("vigência chega com diálogo aberto: mostra erro e recarrega sem fechar", async () => {
  const { menu, cancel, history } = await prices();
  cancel.mockRejectedValue(new ProblemError(problemFromCode("sale.price_in_effect")));
  await userEvent.click(menu);
  await userEvent.click(screen.getByRole("menuitem", { name: "Excluir" }));
  await userEvent.click(await screen.findByRole("button", { name: "Confirmar exclusão" }));
  const dialog = screen.getByRole("dialog", { name: "Excluir este preço agendado?" });
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(C.problemCodeInfo("sale.price_in_effect").message);
  await waitFor(() => expect(history.mock.calls.length).toBeGreaterThan(1));
});
