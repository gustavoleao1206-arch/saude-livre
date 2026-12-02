import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProfileCalendars } from "@/features/profile/calendars/profile-calendars";
import { CALENDAR_PRIVACY_NOTICE } from "@/features/profile/calendars/feed-manager";
import { SubscribedCalendarsPage } from "@/features/appointments/calendar/subscribed-calendars";
const api = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  renew: vi.fn(),
  revoke: vi.fn(),
  networkList: vi.fn(),
  networkRevoke: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/features/profile/calendar-feeds-data", async (original) => ({
  ...(await original<object>()),
  createCalendarFeedsData: () => api,
}));
const session = getMockSession("admin");
const managerSession: C.SessionContext = {
  ...getMockSession("gerente"),
  permissions: ["appointments.read"],
  networkPermissions: [],
  units: [
    { ...session.units[0]!, permissions: ["appointments.read"] },
    { ...session.units[2]!, permissions: ["appointments.read"] },
    {
      ...session.units[1]!,
      code: "SSA-01",
      name: "Salvador",
      city: "Salvador",
      uf: "BA",
      timezone: "America/Bahia",
      permissions: [],
    },
  ],
};
const feed: C.CalendarFeed = {
  id: "019a0000-0000-7000-8000-000000000009",
  unitId: session.activeUnitId,
  unitName: session.units[0]!.name,
  createdAt: "2026-12-01T12:00:00.000Z",
  expiresAt: "2027-03-01T12:00:00.000Z",
  revokedAt: null,
  lastFetchedAt: null,
  fetchCount: 0,
};
const secret = `https://calendar.example.test/api/v1/calendar-feeds/${"a".repeat(43)}.ics`;
const created = C.CalendarFeedCreatedSchema.parse({ feed, url: secret });
function tree(node: ReactNode = <ProfileCalendars />, context = session) {
  return <SessionProvider session={context}>{node}</SessionProvider>;
}
function rowAction(name: "Renovar" | "Revogar") {
  return within(screen.getByRole("group", { name: `Ações de ${feed.unitName}` })).getByRole("button", { name });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-02T15:00:00Z"));
  Object.values(api).forEach((fn) => fn.mockReset());
  api.list.mockResolvedValue({ items: [] });
  api.create.mockResolvedValue(created);
  api.renew.mockResolvedValue(created);
  api.revoke.mockResolvedValue({ ...feed, revokedAt: "2026-12-02T15:00:00Z" });
  api.networkList.mockResolvedValue({ items: [{ ...feed, user: { id: session.user.id, name: "Pessoa Fictícia" } }] });
  api.networkRevoke.mockResolvedValue({ ...feed, revokedAt: "2026-12-02T15:00:00Z" });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("confirma LGPD antes de gerar; mostra uma vez, copia, apaga ao fechar e não persiste", async () => {
  const user = userEvent.setup();
  const copy = vi.spyOn(navigator.clipboard, "writeText");
  const local = vi.spyOn(Storage.prototype, "setItem");
  const push = vi.spyOn(window.history, "pushState");
  const replace = vi.spyOn(window.history, "replaceState");
  render(tree());
  await screen.findByText("Nenhum link de assinatura");
  const trigger = screen.getByRole("button", { name: "Gerar link de assinatura" });
  await user.click(trigger);
  expect(api.create).not.toHaveBeenCalled();
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText(CALENDAR_PRIVACY_NOTICE)).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Cancelar" })).toHaveFocus();
  await user.tab();
  expect(within(dialog).getByRole("button", { name: "Confirmar" })).toHaveFocus();
  api.list.mockResolvedValue({ items: [feed] });
  await user.click(within(dialog).getByRole("button", { name: "Confirmar" }));
  const address = await screen.findByRole("textbox", { name: "Endereço de assinatura" });
  expect(address).toHaveValue(secret);
  expect(address).toHaveFocus();
  expect(screen.getByText("Este endereço não aparece de novo. Se perder, gere outro.")).toBeVisible();
  expect(screen.getByText(/Outras agendas → \+ → Do URL/)).toBeVisible();
  expect(screen.getByText(/Arquivo → Nova Assinatura/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Copiar" }));
  expect(copy).toHaveBeenCalledWith(secret);
  await user.click(screen.getByRole("button", { name: "Fechar painel" }));
  expect(screen.queryByDisplayValue(secret)).not.toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await waitFor(() => expect(trigger).toHaveFocus());
  await user.click(rowAction("Renovar"));
  expect(screen.queryByDisplayValue(secret)).not.toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(local).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  expect(api.create).toHaveBeenCalledExactlyOnceWith(session.units[0]!.id, expect.any(String));
});

it("uma tentativa do mesmo pedido reutiliza a chave; um novo pedido recebe outra", async () => {
  const user = userEvent.setup();
  api.create.mockRejectedValueOnce(new Error("Falha fictícia"));
  render(tree());
  await screen.findByText("Nenhum link de assinatura");
  await user.click(screen.getByRole("button", { name: "Gerar link de assinatura" }));
  await user.click(screen.getByRole("button", { name: "Confirmar" }));
  await user.click(await screen.findByRole("button", { name: "Tentar de novo" }));
  await screen.findByDisplayValue(secret);
  expect(api.create.mock.calls[0]![1]).toBe(api.create.mock.calls[1]![1]);
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Gerar link de assinatura" }));
  await user.click(screen.getByRole("button", { name: "Confirmar" }));
  await screen.findByDisplayValue(secret);
  expect(api.create.mock.calls[2]![1]).not.toBe(api.create.mock.calls[1]![1]);
});

it("mostra Vence em breve, última busca, contagem, e confirma a renovação do link", async () => {
  const user = userEvent.setup();
  api.list.mockResolvedValue({
    items: [{ ...feed, expiresAt: "2026-12-10T12:00:00Z", lastFetchedAt: "2026-12-02T12:00:00Z", fetchCount: 12 }],
  });
  render(tree());
  expect(await screen.findByText("Vence em breve")).toBeVisible();
  expect(screen.getByText("Renove para continuar recebendo os horários.")).toBeVisible();
  expect(screen.getByText("02/12/2026, 09:00")).toBeVisible();
  expect(screen.getByText("12")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Gerar link de assinatura" })).not.toBeInTheDocument();
  await user.click(rowAction("Renovar"));
  expect(api.renew).not.toHaveBeenCalled();
  expect(screen.getByText(/O link atual deixa de valer/)).toBeVisible();
  expect(screen.getByText(CALENDAR_PRIVACY_NOTICE)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Confirmar" }));
  await screen.findByDisplayValue(secret);
  expect(api.renew).toHaveBeenCalledExactlyOnceWith(feed.id, expect.any(String));
});

it("revoga somente depois da confirmação e devolve o foco", async () => {
  const user = userEvent.setup();
  api.list.mockResolvedValue({ items: [feed] });
  render(tree());
  await screen.findByText("Ainda não buscado");
  await user.click(rowAction("Revogar"));
  expect(screen.getByText("O calendário assinado para de receber os horários.")).toBeVisible();
  expect(api.revoke).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(rowAction("Revogar")).toHaveFocus();
  await user.click(rowAction("Revogar"));
  api.list.mockResolvedValue({ items: [{ ...feed, revokedAt: "2026-12-02T15:00:00Z" }] });
  await user.click(screen.getByRole("button", { name: "Confirmar" }));
  expect(await screen.findByText("Link revogado.")).toBeVisible();
  expect(api.revoke).toHaveBeenCalledExactlyOnceWith(feed.id, expect.any(String));
  expect(await screen.findByText("Nenhum link em vigor")).toBeVisible();
});

it("oferece MCZ e REC, inicia na ativa e gera o link de REC com MCZ ativa", async () => {
  const user = userEvent.setup();
  const rec = managerSession.units[1]!;
  api.create.mockResolvedValue({ ...created, feed: { ...feed, unitId: rec.id, unitName: rec.name } });
  render(tree(undefined, managerSession));
  await screen.findByText("Nenhum link de assinatura");
  const selector = screen.getByRole("combobox", { name: "Unidade" });
  expect(
    within(selector)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Ponta Verde", "Boa Viagem"]);
  expect(selector).toHaveValue(managerSession.activeUnitId);
  expect(
    screen.queryByText("Para conferir o acesso em outra unidade, selecione-a no seletor de unidade do sistema."),
  ).not.toBeInTheDocument();
  await user.selectOptions(selector, rec.id);
  await user.click(screen.getByRole("button", { name: "Gerar link de assinatura" }));
  expect(within(screen.getByRole("dialog")).getByText(rec.name)).toBeVisible();
  expect(api.create).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Confirmar" }));
  await screen.findByDisplayValue(secret);
  expect(api.create).toHaveBeenCalledExactlyOnceWith(rec.id, expect.any(String));
});

it("mantém REC como seleção inicial quando ela é a ativa", async () => {
  render(tree(undefined, { ...managerSession, activeUnitId: managerSession.units[1]!.id }));
  await screen.findByText("Nenhum link de assinatura");
  expect(screen.getByRole("combobox", { name: "Unidade" })).toHaveValue(managerSession.units[1]!.id);
});

it("oculta Calendários com SSA ativa sem permissão, mesmo com acesso em MCZ e REC", () => {
  render(tree(undefined, { ...managerSession, activeUnitId: managerSession.units[2]!.id, permissions: [] }));
  expect(screen.queryByRole("region", { name: "Calendários" })).not.toBeInTheDocument();
  expect(api.list).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
});

it("a permissão de rede exibe a seção e todas as unidades mesmo sem permissão na ativa", async () => {
  render(tree(undefined, { ...managerSession, permissions: [], networkPermissions: ["appointments.read"] }));
  await screen.findByText("Nenhum link de assinatura");
  expect(screen.getByRole("region", { name: "Calendários" })).toBeVisible();
  expect(within(screen.getByRole("combobox", { name: "Unidade" })).getAllByRole("option")).toHaveLength(3);
});

it("filtra unidades pelas permissões conhecidas e desmonta o segredo ao trocar unidade", async () => {
  const user = userEvent.setup();
  const localSession = { ...session, networkPermissions: [], permissions: ["appointments.read" as const] };
  const view = render(tree(undefined, localSession));
  expect(screen.getAllByRole("option")).toHaveLength(1);
  await screen.findByText("Nenhum link de assinatura");
  await user.click(screen.getByRole("button", { name: "Gerar link de assinatura" }));
  await user.click(screen.getByRole("button", { name: "Confirmar" }));
  await screen.findByDisplayValue(secret);
  view.rerender(tree(undefined, { ...localSession, activeUnitId: session.units[1]!.id }));
  expect(screen.queryByDisplayValue(secret)).not.toBeInTheDocument();
  view.unmount();
  api.list.mockClear();
  render(tree(undefined, { ...session, permissions: [], networkPermissions: [] }));
  expect(screen.queryByRole("region", { name: "Calendários" })).not.toBeInTheDocument();
  expect(api.list).not.toHaveBeenCalled();
});

it("lista pode falhar e ser carregada novamente", async () => {
  api.list.mockRejectedValueOnce(new Error("Falha fictícia"));
  render(tree());
  expect(screen.getByRole("status")).toHaveTextContent("Carregando");
  await userEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
  expect(await screen.findByText("Nenhum link de assinatura")).toBeVisible();
});

it("administrador vê pessoa, unidade e confirmação; revoga pela fachada da rede", async () => {
  const user = userEvent.setup();
  render(tree(<SubscribedCalendarsPage />));
  expect(await screen.findByText("Pessoa Fictícia")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Calendários assinados" })).toBeVisible();
  expect(api.list).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Revogar" }));
  expect(screen.getByText("A pessoa deixa de receber os horários no calendário dela")).toBeVisible();
  api.networkList.mockResolvedValue({ items: [] });
  await user.click(screen.getByRole("button", { name: "Confirmar" }));
  expect(await screen.findByText("Nenhum link em vigor")).toBeVisible();
  expect(api.networkRevoke).toHaveBeenCalledExactlyOnceWith(feed.id, expect.any(String));
  expect(api.revoke).not.toHaveBeenCalled();
});

it("sem admin.users.manage não consulta nem mostra links da rede", () => {
  render(tree(<SubscribedCalendarsPage />, { ...session, permissions: ["appointments.read"], networkPermissions: [] }));
  expect(screen.getByText(/Você não tem acesso a esta área/)).toBeVisible();
  expect(api.networkList).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Revogar" })).not.toBeInTheDocument();
});

it("erro na lista administrativa tem nova tentativa e vazio", async () => {
  api.networkList.mockRejectedValueOnce(new Error("Falha fictícia")).mockResolvedValue({ items: [] });
  render(tree(<SubscribedCalendarsPage />));
  await userEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
  expect(await screen.findByText("Nenhum link em vigor")).toBeVisible();
});

it.each(["renew", "revoke", "networkRevoke"] as const)(
  "%s mantém a chave quando a resposta falha",
  async (operation) => {
    const user = userEvent.setup();
    api.list.mockResolvedValue({ items: [feed] });
    api[operation].mockRejectedValueOnce(new Error("Falha fictícia"));
    render(tree(operation === "networkRevoke" ? <SubscribedCalendarsPage /> : <ProfileCalendars />));
    await screen.findByText("Ainda não buscado");
    await user.click(
      operation === "networkRevoke"
        ? screen.getByRole("button", { name: "Revogar" })
        : rowAction(operation === "renew" ? "Renovar" : "Revogar"),
    );
    await user.click(screen.getByRole("button", { name: "Confirmar" }));
    await user.click(await screen.findByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(api[operation]).toHaveBeenCalledTimes(2));
    expect(api[operation].mock.calls[0]).toEqual(api[operation].mock.calls[1]);
    if (operation === "renew") await screen.findByDisplayValue(secret);
    else await screen.findByText("Link revogado.");
  },
);

it("bloqueia envio duplo e descarta uma resposta tardia após trocar a unidade", async () => {
  const user = userEvent.setup();
  let finish!: (value: C.CalendarFeedCreated) => void;
  api.create.mockReturnValueOnce(
    new Promise<C.CalendarFeedCreated>((resolve) => {
      finish = resolve;
    }),
  );
  const view = render(tree());
  await screen.findByText("Nenhum link de assinatura");
  await user.click(screen.getByRole("button", { name: "Gerar link de assinatura" }));
  await user.dblClick(screen.getByRole("button", { name: "Confirmar" }));
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Confirmar" })).toBeDisabled();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog")).toBeVisible();
  view.rerender(tree(undefined, { ...session, activeUnitId: session.units[1]!.id }));
  finish(created);
  await screen.findByText("Nenhum link de assinatura");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByDisplayValue(secret)).not.toBeInTheDocument();
});
