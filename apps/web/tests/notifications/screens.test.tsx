import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { NotificationBell } from "@/features/notifications/bell";
import { NotificationsPage } from "@/features/notifications/list";
import { NotificationSettingsPage } from "@/features/notifications/settings";
import { NotificationItems, notificationHref } from "@/features/notifications/items";
import { describeChanges } from "@/features/admin/audit-changes";
import { installBrowserMocks } from "../browser-mocks";

const api = vi.hoisted(() => ({ list: vi.fn(), markSeen: vi.fn(), settings: vi.fn(), updateSettings: vi.fn() }));
const factory = vi.hoisted(() => vi.fn());
vi.mock("@/features/notifications/data", () => ({
  createNotificationsData: (session: C.SessionContext) => {
    factory(session);
    return api;
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const session = getMockSession("admin");
const refId = "00000000-0000-4000-8000-000000000052";
function notification(overrides: Record<string, unknown> = {}): C.Notification {
  return C.NotificationSchema.parse({
    key: `stock:lot_expiring:${refId}`,
    source: "stock",
    kind: "lot_expiring",
    entityType: "lot",
    severity: "warning",
    unitId: session.activeUnitId,
    unitName: "Unidade sintética",
    refId,
    at: "2026-11-29",
    seen: false,
    message: "Lote sintético perto do vencimento",
    ...overrides,
  });
}
const defaults = {
  items: C.NOTIFICATION_ROUTINES.map((routine) => ({
    routine,
    enabled: C.NOTIFICATION_ROUTINE_CATALOG[routine].enabledByDefault,
    days: C.NOTIFICATION_ROUTINE_CATALOG[routine].days?.default ?? null,
    updatedAt: null,
  })),
};
function mount(element: React.ReactNode, context = session) {
  return render(<SessionProvider session={context}>{element}</SessionProvider>);
}
function visible(value: "hidden" | "visible") {
  Object.defineProperty(document, "visibilityState", { configurable: true, value });
  document.dispatchEvent(new Event("visibilitychange"));
}
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.clearAllMocks();
  visible("visible");
  api.list.mockResolvedValue({ items: [notification()], unseen: 1 });
  api.markSeen.mockResolvedValue({ marked: 1 });
  api.settings.mockResolvedValue(defaults);
  api.updateSettings.mockResolvedValue(defaults);
});
afterEach(() => {
  vi.useRealTimers();
  document.documentElement.classList.remove("dark");
});

it("anuncia a contagem real e limita o selo a 9+", async () => {
  api.list.mockResolvedValue({ items: [], unseen: 12 });
  const { container } = mount(<NotificationBell />);
  expect(await screen.findByRole("button", { name: "Avisos: 12 não vistos" })).toBeVisible();
  expect(screen.getByText("9+")).toBeVisible();
  expect(container.querySelector('[aria-live="polite"]')).toHaveTextContent("Avisos: 12 não vistos");
});
it("abre os oito primeiros, marca somente os não vistos mostrados e atualiza a contagem", async () => {
  const items = Array.from({ length: 10 }, (_, i) =>
    notification({ key: `stock:lot_expiring:000${i}`, message: `Aviso sintético ${i}` }),
  );
  api.list.mockResolvedValue({ items, unseen: 10 });
  mount(<NotificationBell />);
  await userEvent.click(await screen.findByRole("button", { name: "Avisos: 10 não vistos" }));
  const panel = await screen.findByRole("dialog", { name: "Avisos" });
  expect(within(panel).getAllByRole("listitem")).toHaveLength(8);
  expect(api.markSeen).toHaveBeenCalledWith(items.slice(0, 8).map((item) => item.key));
  await waitFor(() => expect(document.querySelector('[aria-live="polite"]')).toHaveTextContent("Avisos: 2 não vistos"));
  expect(screen.queryByText("Aviso sintético 8")).not.toBeInTheDocument();
  expect(within(panel).getByRole("link", { name: "Ver todos" })).toHaveAttribute("href", "/avisos");
});
it("prende o foco no painel e o devolve ao sino ao fechar por Escape", async () => {
  mount(<NotificationBell />);
  const button = await screen.findByRole("button", { name: "Avisos: 1 não visto" });
  button.focus();
  await userEvent.keyboard("{Enter}");
  const panel = await screen.findByRole("dialog");
  const last = within(panel).getByRole("link", { name: "Ver todos" });
  last.focus();
  await userEvent.tab();
  expect(within(panel).getByRole("button", { name: "Fechar avisos" })).toHaveFocus();
  await userEvent.tab({ shift: true });
  expect(last).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(button).toHaveFocus());
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
it("não marca itens já vistos e permite tentar de novo se a marcação falhar", async () => {
  api.markSeen.mockRejectedValueOnce(new Error("falha sintética"));
  mount(<NotificationBell />);
  await userEvent.click(await screen.findByRole("button", { name: "Avisos: 1 não visto" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível marcar");
  expect(document.querySelector('[aria-live="polite"]')).toHaveTextContent("Avisos: 1 não visto");
  await userEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
  await waitFor(() => expect(api.markSeen).toHaveBeenCalledTimes(2));
  api.list.mockResolvedValue({ items: [notification({ seen: true })], unseen: 0 });
  await userEvent.keyboard("{Escape}");
  await userEvent.click(await screen.findByRole("button", { name: "Avisos: 0 não vistos" }));
  expect(api.markSeen).toHaveBeenCalledTimes(2);
});
it("falha da leitura retira a contagem e mostra erro com nova tentativa", async () => {
  api.list.mockRejectedValue(new Error("falha sintética"));
  mount(<NotificationBell />);
  await userEvent.click(screen.getByRole("button", { name: "Avisos" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível carregar os avisos.");
  expect(document.querySelector('[aria-live="polite"]')).toBeEmptyDOMElement();
  api.list.mockResolvedValue({ items: [], unseen: 0 });
  await userEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
  expect(await screen.findByText("Nenhum aviso nesta unidade.")).toBeVisible();
});
it("lê a cada cinco minutos visíveis e suspende leituras enquanto a aba está oculta", async () => {
  vi.useFakeTimers();
  visible("hidden");
  const view = mount(<NotificationBell />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(600_000);
  });
  expect(api.list).not.toHaveBeenCalled();
  await act(async () => {
    visible("visible");
  });
  expect(api.list).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(299_999);
  });
  expect(api.list).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(api.list).toHaveBeenCalledTimes(2);
  await act(async () => {
    visible("hidden");
    await vi.advanceTimersByTimeAsync(600_000);
  });
  expect(api.list).toHaveBeenCalledTimes(2);
  view.unmount();
  await act(async () => {
    visible("visible");
    await vi.advanceTimersByTimeAsync(600_000);
  });
  expect(api.list).toHaveBeenCalledTimes(2);
});
it("troca de unidade descarta a resposta atrasada da unidade anterior", async () => {
  let resolve!: (value: C.NotificationList) => void;
  api.list.mockImplementationOnce(
    () =>
      new Promise<C.NotificationList>((done) => {
        resolve = done;
      }),
  );
  const view = mount(<NotificationsPage />);
  const next = { ...session, activeUnitId: session.units[1]!.id };
  api.list.mockResolvedValue({ items: [], unseen: 0 });
  view.rerender(
    <SessionProvider session={next}>
      <NotificationsPage />
    </SessionProvider>,
  );
  expect(await screen.findByText("Nenhum aviso nesta unidade.")).toBeVisible();
  expect(factory).toHaveBeenLastCalledWith(next);
  await act(async () => resolve({ items: [notification()], unseen: 1 }));
  expect(screen.queryByText("Lote sintético perto do vencimento")).not.toBeInTheDocument();
});

it.each([
  [{}, `/estoque/lotes#${refId}`],
  [{ entityType: "stock_transfer", kind: "transfer_to_receive" }, `/estoque/transferencias/${refId}`],
  [{ entityType: "stock_inventory", kind: "inventory_awaiting_approval" }, `/estoque/inventarios/${refId}`],
  [{ entityType: "unit", kind: "daily_check_pending" }, "/estoque/inventarios"],
  [{ entityType: "unit", kind: "inventory_overdue" }, "/estoque/inventarios"],
  [{ entityType: "stock_open_vial", kind: "open_vial_expired" }, "/estoque/lotes#frascos-abertos"],
  [{ source: "finance", kind: "title_overdue", entityType: null }, "/financeiro"],
  [{ source: "sales", kind: "cash_session_day_over", entityType: null }, "/caixa"],
  [{ source: "sales", kind: "sale_request_pending", entityType: null }, "/vendas/aprovacoes"],
  [{ source: "sales", kind: "sale_unpaid_24h", entityType: null }, `/vendas/${refId}`],
  [{ source: "sales", kind: "package_dose_overdue", entityType: null }, "/pacotes"],
  [{ source: "sales", kind: "package_stalled", entityType: null }, "/pacotes"],
  [{ source: "sales", kind: "package_expired", entityType: null }, "/pacotes"],
] as const)("monta o link de %j", (overrides, href) => {
  render(<NotificationItems items={[notification(overrides)]} />);
  expect(screen.getByRole("link")).toHaveAttribute("href", href);
  expect(screen.getByText("Atenção")).toBeVisible();
  expect(screen.getByText(/Unidade sintética/)).toHaveTextContent("29/11/2026");
});
it("filtra a lista por módulo e por não vistos", async () => {
  api.list.mockResolvedValue({
    items: [
      notification(),
      notification({
        key: "finance:title_overdue:0001",
        source: "finance",
        kind: "title_overdue",
        entityType: null,
        message: "Título sintético vencido",
        seen: true,
      }),
    ],
    unseen: 1,
  });
  mount(<NotificationsPage />);
  await screen.findByText("Título sintético vencido");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Módulo" }), "finance");
  expect(screen.queryByText("Lote sintético perto do vencimento")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("checkbox", { name: "Só não vistos" }));
  expect(screen.getByText("Nenhum aviso corresponde aos filtros.")).toBeVisible();
  await userEvent.selectOptions(screen.getByRole("combobox"), "stock");
  expect(screen.getByText("Lote sintético perto do vencimento")).toBeVisible();
});
it("mostra treze rotinas, três prazos independentes e salva todas com liga/desliga", async () => {
  mount(<NotificationSettingsPage />);
  const switches = await screen.findAllByRole("switch");
  expect(switches).toHaveLength(13);
  const input = screen.getByRole("spinbutton", { name: "Avisar quantos dias antes de o lote vencer" });
  expect(screen.getAllByRole("spinbutton")).toHaveLength(3);
  expect(input.closest("div.rounded-lg")).toHaveTextContent("Lote perto do vencimento");
  await userEvent.click(screen.getByRole("switch", { name: "Transferência a receber" }));
  fireEvent.change(input, { target: { value: "90" } });
  const overdue = screen.getByRole("spinbutton", { name: "Avisar depois de quantos dias sem inventário completo" });
  expect(overdue).toHaveValue(30);
  expect(overdue).toHaveAttribute("min", String(C.NOTIFICATION_ROUTINE_CATALOG.inventory_overdue.days!.min));
  expect(overdue).toHaveAttribute("max", String(C.NOTIFICATION_ROUTINE_CATALOG.inventory_overdue.days!.max));
  fireEvent.change(overdue, { target: { value: "180" } });
  const title = screen.getByRole("spinbutton", { name: "Avisar quantos dias antes de o título vencer" });
  expect(title).toHaveValue(7);
  expect(title).toHaveAttribute("max", "30");
  fireEvent.change(title, { target: { value: "10" } });
  // A sugestão de compra nasce desligada; ligar é escolha da rede.
  const weekly = screen.getByRole("switch", { name: "Sugestão de compra da semana" });
  expect(weekly).not.toBeChecked();
  await userEvent.click(weekly);
  for (const routine of ["daily_stock_check", "inventory_overdue", "open_vial_expired"] as const) {
    expect(screen.getByRole("switch", { name: C.NOTIFICATION_ROUTINE_CATALOG[routine].label })).toBeVisible();
  }
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  expect(api.updateSettings).toHaveBeenCalledWith({
    items: defaults.items.map(({ routine, enabled, days }) => ({
      routine,
      enabled: routine === "transfer_to_receive" ? false : routine === "purchase_suggestion_weekly" ? true : enabled,
      days: { lot_expiring: 90, inventory_overdue: 180, title_due_soon: 10 }[routine as string] ?? days,
    })),
  });
  expect(await screen.findByRole("status")).toHaveTextContent("Rotinas salvas para toda a rede.");
});
it.each(["", "0", "91", "1.5"])("recusa prazo inválido %s e foca o campo", async (value) => {
  mount(<NotificationSettingsPage />);
  const input = await screen.findByRole("spinbutton", { name: "Avisar quantos dias antes de o lote vencer" });
  fireEvent.change(input, { target: { value } });
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Informe um número inteiro de 1 a 90 dias.");
  expect(input).toHaveFocus();
  expect(api.updateSettings).not.toHaveBeenCalled();
});
it("aceita o limite de um dia", async () => {
  mount(<NotificationSettingsPage />);
  fireEvent.change(await screen.findByRole("spinbutton", { name: "Avisar quantos dias antes de o lote vencer" }), {
    target: { value: "1" },
  });
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  expect(
    api.updateSettings.mock.calls[0]![0].items.find((item: C.NotificationSetting) => item.routine === "lot_expiring")
      .days,
  ).toBe(1);
});
it("sem permissão de rede não consulta nem mostra controles", () => {
  mount(<NotificationSettingsPage />, { ...session, networkPermissions: [] });
  expect(screen.getByRole("status")).toHaveTextContent("Esta configuração é do Administrador da rede.");
  expect(screen.queryByRole("button", { name: "Salvar" })).not.toBeInTheDocument();
  expect(api.settings).not.toHaveBeenCalled();
});
it("permite repetir a leitura e salvar novamente após falhas de configuração", async () => {
  api.settings.mockRejectedValueOnce(new Error("falha sintética"));
  api.updateSettings.mockRejectedValueOnce(new Error("falha sintética"));
  mount(<NotificationSettingsPage />);
  await userEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
  await userEvent.click(await screen.findByRole("button", { name: "Salvar" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível salvar");
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Rotinas salvas");
});
it("auditoria traduz rotinas e preserva o rótulo de doses dos outros módulos", () => {
  expect(describeChanges({ items: [{ routine: "lot_expiring", enabled: false, days: 15 }] })).toEqual([
    { label: "Rotinas de avisos", value: "Lote perto do vencimento: Desligada; Antecedência: 15 dias" },
  ]);
  expect(describeChanges({ items: 3 })).toEqual([{ label: "Doses", value: "3" }]);
});

const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run: (element: Element, options: object) => Promise<{ violations: unknown[] }>;
};
describe.each(["claro", "escuro"])("axe no tema %s", (theme) => {
  it.each(["lista", "rotinas", "sino"])("%s sem violações estruturais", async (view) => {
    document.documentElement.classList.toggle("dark", theme === "escuro");
    const { container } = mount(
      view === "lista" ? (
        <NotificationsPage />
      ) : view === "rotinas" ? (
        <NotificationSettingsPage />
      ) : (
        <NotificationBell />
      ),
    );
    if (view === "sino") await userEvent.click(await screen.findByRole("button", { name: "Avisos: 1 não visto" }));
    else if (view === "rotinas") await screen.findByRole("button", { name: "Salvar" });
    else await screen.findByText("Lote sintético perto do vencimento");
    const root = view === "sino" ? screen.getByRole("dialog") : container;
    // O jsdom não calcula contraste nem geometria; a checagem visual é separada.
    expect((await axe.run(root, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
    if (process.env.NOTIFICATIONS_VISUAL_DIR) {
      mkdirSync(process.env.NOTIFICATIONS_VISUAL_DIR, { recursive: true });
      writeFileSync(`${process.env.NOTIFICATIONS_VISUAL_DIR}/${view}-${theme}.html`, root.outerHTML);
    }
  });
});

it.each(["", "0", "181", "1.5"])("valida só o prazo de inventário inválido %s e foca esse campo", async (value) => {
  mount(<NotificationSettingsPage />);
  const input = await screen.findByRole("spinbutton", {
    name: "Avisar depois de quantos dias sem inventário completo",
  });
  fireEvent.change(input, { target: { value } });
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Informe um número inteiro de 1 a 180 dias.");
  expect(input).toHaveFocus();
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByRole("spinbutton", { name: "Avisar quantos dias antes de o lote vencer" })).not.toHaveAttribute(
    "aria-invalid",
    "true",
  );
  expect(api.updateSettings).not.toHaveBeenCalled();
});

it.each([
  ["purchases", "purchase_suggestion", null, "/compras/sugestao"],
  ["companies", "contract_renewal", refId, `/empresas/contratos/${refId}`],
  ["companies", "contract_ends", null, "/empresas/contratos"],
  ["finance", "title_due_soon", refId, "/financeiro"],
  ["sales", "sale_request_pending", refId, "/vendas/aprovacoes"],
  // ADR-0072: a lista já filtrada, sem nada da pessoa no endereço.
  ["official_records", "send_late", null, "/aplicacoes/envios?prazo=atrasadas"],
  ["official_records", "send_due_soon", null, "/aplicacoes/envios?prazo=perto"],
])("o aviso de %s (%s) abre a tela dele", (source, kind, ref, href) => {
  expect(
    notificationHref(
      notification({
        key: `${source}:${kind}:0001`,
        source,
        kind,
        entityType: null,
        refId: ref,
        message: "Aviso sintético",
      }),
    ),
  ).toBe(href);
});
