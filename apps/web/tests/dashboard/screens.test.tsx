import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { createDashboardManagementMock } from "@/mocks/dashboard-management/data";
import type { DashboardManagementData } from "@/features/dashboard/data";
import { Dashboard } from "@/features/dashboard/dashboard";
import { ManagementPanel } from "@/features/dashboard/management";
import { ManagementIndicator } from "@/features/dashboard/management-indicator";
import { managerSession } from "./unit-session";
import { ProblemError, problemFromCode } from "@/lib/api/problem";

const calls = vi.hoisted(() => ({
  management: vi.fn(),
  breakdown: vi.fn(),
  search: "",
  listeners: new Set<() => void>(),
  transform: undefined as ((api: DashboardManagementData) => DashboardManagementData) | undefined,
}));
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
    useSearchParams: () =>
      new URLSearchParams(
        useSyncExternalStore(
          (cb) => {
            calls.listeners.add(cb);
            return () => {
              calls.listeners.delete(cb);
            };
          },
          () => calls.search,
        ),
      ),
  };
});
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
vi.mock("@/features/appointments/data", () => ({
  createAppointmentsData: () => ({ list: async () => ({ items: [], timezone: "America/Maceio" }) }),
}));
vi.mock("@/features/dashboard/data", () => ({
  createDashboardManagementData: (session: C.SessionContext) => {
    const original = createDashboardManagementMock(session);
    const api = calls.transform?.(original) ?? original;
    return {
      management: (query: C.DashboardManagementQuery) => {
        calls.management(query);
        return api.management(query);
      },
      breakdown: (query: C.DashboardBreakdownQuery) => {
        calls.breakdown(query);
        return api.breakdown(query);
      },
    };
  },
}));
// JSDOM não calcula dimensões. Mantemos os gráficos reais e fixamos só o contêiner responsivo.
vi.mock("recharts", async (original) => {
  const actual = await original<typeof import("recharts")>();
  const { cloneElement } = await import("react");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      cloneElement(children, { width: 640, height: 288 } as object),
  };
});
const base = getMockSession("admin");
const session: C.SessionContext = {
  ...base,
  permissions: [...base.permissions, "dashboard.management.read"],
  networkPermissions: [...base.networkPermissions, "dashboard.management.read"],
};
const initialSearch = "period=custom&from=2026-11-01&to=2026-11-30&groupBy=day&compare=previous";
function mount(ui: ReactNode = <ManagementPanel />, context = session) {
  return render(<SessionProvider session={context}>{ui}</SessionProvider>);
}
function navigate(search: string) {
  calls.search = search;
  for (const cb of calls.listeners) cb();
}
async function ready() {
  await screen.findByText(/Período: 01\/11\/2026/);
}
beforeEach(() => {
  calls.management.mockClear();
  calls.breakdown.mockClear();
  calls.transform = undefined;
  calls.search = initialSearch;
  vi.spyOn(window.history, "replaceState").mockImplementation((_data, _unused, url) =>
    navigate(String(url).split("?")[1] ?? ""),
  );
});

describe("Painel gerencial", () => {
  it("oferece MCZ e REC ao gerente com MCZ ativa e consulta REC sem trocar a ativa", async () => {
    const user = userEvent.setup();
    mount(undefined, managerSession);
    await ready();
    const selector = screen.getByRole("combobox", { name: "Unidade" });
    expect(
      within(selector)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Todas as minhas unidades", "Ponta Verde", "Boa Viagem"]);
    await user.selectOptions(selector, managerSession.units[1]!.id);
    await waitFor(() =>
      expect(calls.management).toHaveBeenLastCalledWith(
        expect.objectContaining({ unitId: managerSession.units[1]!.id }),
      ),
    );
  });
  it("oculta o painel com SSA ativa sem permissão, mesmo com acesso em MCZ e REC", () => {
    mount(<Dashboard />, { ...managerSession, activeUnitId: managerSession.units[2]!.id, permissions: [] });
    expect(screen.queryByRole("heading", { name: "Painel gerencial" })).not.toBeInTheDocument();
    expect(calls.management).not.toHaveBeenCalled();
    expect(calls.breakdown).not.toHaveBeenCalled();
  });
  it("aparece com permissão de rede ou ativa; sem permissão preserva o Dashboard", async () => {
    const first = mount(<Dashboard />, { ...session, permissions: [] });
    expect(screen.getByRole("heading", { level: 2, name: "Painel gerencial" })).toBeVisible();
    await ready();
    first.unmount();
    const local = mount(<ManagementPanel />, { ...session, networkPermissions: [] });
    expect(screen.getByRole("option", { name: "Todas as minhas unidades" })).toBeInTheDocument();
    expect(within(screen.getByLabelText("Unidade")).getAllByRole("option")).toHaveLength(2);
    await ready();
    local.unmount();
    calls.management.mockClear();
    mount(<Dashboard />, { ...base, permissions: [], networkPermissions: [] });
    expect(screen.queryByRole("heading", { name: "Painel gerencial" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Seu acesso" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Vendas do dia" })).toBeVisible();
    expect(calls.management).not.toHaveBeenCalled();
  });
  it("chama a fachada com cada filtro e escreve somente filtros agregados na URL", async () => {
    const user = userEvent.setup();
    mount();
    await ready();
    await user.selectOptions(screen.getByLabelText("Unidade"), session.activeUnitId);
    await waitFor(() =>
      expect(calls.management).toHaveBeenLastCalledWith(
        expect.objectContaining({ unitId: session.activeUnitId, from: "2026-11-01", to: "2026-11-30" }),
      ),
    );
    await user.selectOptions(screen.getByLabelText("Agrupar por"), "week");
    await waitFor(() =>
      expect(calls.management).toHaveBeenLastCalledWith(expect.objectContaining({ groupBy: "week" })),
    );
    await user.selectOptions(screen.getByLabelText("Comparar com"), "last_year");
    await waitFor(() =>
      expect(calls.management).toHaveBeenLastCalledWith(expect.objectContaining({ compare: "last_year" })),
    );
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "2026-10-01" } });
    fireEvent.change(screen.getByLabelText("Até"), { target: { value: "2026-12-01" } });
    await waitFor(() =>
      expect(calls.management).toHaveBeenLastCalledWith(
        expect.objectContaining({ from: "2026-10-01", to: "2026-12-01", groupBy: "week" }),
      ),
    );
    await user.selectOptions(screen.getByLabelText("Período"), "year");
    await waitFor(() =>
      expect(calls.management).toHaveBeenLastCalledWith(expect.objectContaining({ groupBy: "month" })),
    );
    await user.selectOptions(screen.getByLabelText("Unidade"), "");
    await waitFor(() => expect(calls.management.mock.lastCall?.[0].unitId).toBeUndefined());
    const params = new URLSearchParams(calls.search);
    expect([...params.keys()].sort()).toEqual(["compare", "from", "groupBy", "period", "to"]);
    expect(calls.search).not.toContain(session.user.id);
    expect(calls.search).not.toContain(session.user.email);
    expect(calls.search).not.toContain(session.user.name);
    act(() => navigate(initialSearch));
    await waitFor(() => expect(screen.getByLabelText("Agrupar por")).toHaveValue("day"));
  });
  it("exibe a validação de período no campo Até e permite tentar de novo", async () => {
    mount();
    await ready();
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "2024-01-01" } });
    expect(await screen.findByText("O período vai até 400 dias")).toBeVisible();
    expect(screen.getByLabelText("Até")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Até")).toHaveAccessibleDescription("O período vai até 400 dias");
    const count = calls.management.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(calls.management).toHaveBeenCalledTimes(count + 1));
  });
  it("abre o detalhamento, muda a dimensão, mostra total e devolve o foco", async () => {
    const user = userEvent.setup();
    mount();
    await ready();
    const trigger = screen.getAllByRole("button", { name: "Detalhar Receita líquida" })[0]!;
    await user.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Detalhamento: Receita líquida" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    const table = await within(dialog).findByRole("table");
    const mock = await createDashboardManagementMock(session).management({ from: "2026-11-01", to: "2026-11-30" });
    const total = Number(mock.indicators.find((item) => item.key === "net_revenue")!.current).toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL",
    });
    expect(within(table).getByRole("row", { name: /Total/ })).toHaveTextContent(total.replace(/\s/g, " "));
    await user.selectOptions(within(dialog).getByLabelText("Dimensão"), "vaccine");
    expect(await within(dialog).findByText("Vacina exemplo A")).toBeVisible();
    expect(calls.breakdown).toHaveBeenLastCalledWith({
      from: "2026-11-01",
      to: "2026-11-30",
      unitId: undefined,
      indicator: "net_revenue",
      dimension: "vaccine",
    });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });
  it("em Vendas, o total vendido e o adiantamento ficam separados da receita", async () => {
    const user = userEvent.setup();
    mount();
    await ready();
    expect(screen.getByText("Doses aplicadas e serviços do período")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Total vendido" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Vendas" }));
    expect(await screen.findByRole("heading", { name: "Total vendido" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Adiantamento de clientes" })).toBeVisible();
    expect(screen.getByText("Pago e ainda não aplicado, no fim do período")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Receita líquida" })).not.toBeInTheDocument();
  });
  it("cada gráfico tem tabela com caption e o estoque marca custo zero", async () => {
    const user = userEvent.setup();
    mount();
    await ready();
    for (const [tab, captions] of [
      ["Visão geral", ["Receita, custo, despesas e resultado: valores por período"]],
      [
        "Vendas",
        [
          "Doses vendidas × aplicadas: valores por período",
          "Total vendido por forma de pagamento: valores e participação",
        ],
      ],
      ["Financeiro", ["Despesas por categoria: valores e participação", "A receber vencido hoje por faixa de atraso"]],
      ["Vacinas e estoque", ["Custo por vacina: valores e participação"]],
    ] as const) {
      await user.click(screen.getByRole("tab", { name: tab }));
      if (tab !== "Visão geral") await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
      for (const summary of screen.getAllByText("Mostrar tabela")) await user.click(summary);
      for (const caption of captions) {
        const table = screen.getByRole("table", { name: caption });
        expect(table.querySelector("caption")).toHaveTextContent(caption);
      }
    }
    expect(screen.getAllByText(/Custo zero/).length).toBeGreaterThan(0);
    expect(screen.getByText("Lotes vencendo em 30 dias")).toBeVisible();
    expect(screen.getByText("Lotes vencendo em 60 dias")).toBeVisible();
  });
  it("um clique na barra abre o painel e permite voltar ao botão equivalente", async () => {
    const user = userEvent.setup();
    const view = mount();
    await ready();
    await user.click(screen.getByRole("tab", { name: "Vendas" }));
    const bars = view.container.querySelectorAll(".recharts-bar-rectangle");
    expect(bars.length).toBeGreaterThan(0);
    fireEvent.click(bars[0]!);
    expect(await screen.findByRole("dialog", { name: "Detalhamento: Doses vendidas" })).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toHaveTextContent("Detalhar Doses vendidas"));
  });
  it("mostra erro recuperável, carregamento e estado vazio", async () => {
    let fail = true;
    calls.transform = (api) => ({
      ...api,
      management: async (query) => {
        if (fail) throw new ProblemError(problemFromCode("internal_error"));
        const result = await api.management(query);
        return { ...result, indicators: [], series: [] };
      },
    });
    mount();
    expect(screen.getByRole("status")).toHaveTextContent("Carregando painel gerencial");
    expect(await screen.findByRole("alert")).toBeVisible();
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect((await screen.findAllByText("Sem dados no período")).length).toBeGreaterThan(0);
  });
  it("ignora uma resposta antiga quando o filtro muda", async () => {
    let finish: ((data: C.DashboardManagement) => void) | undefined;
    calls.transform = (api) => ({
      ...api,
      management: (query) =>
        query.groupBy === "day"
          ? new Promise((resolve) => {
              finish = resolve;
            })
          : api.management(query),
    });
    mount();
    await userEvent.selectOptions(screen.getByLabelText("Agrupar por"), "month");
    await ready();
    const old = await createDashboardManagementMock(session).management({ from: "2026-11-01", to: "2026-11-30" });
    await act(async () => {
      finish?.({ ...old, period: { from: "2025-01-01", to: "2025-01-02" } });
    });
    expect(screen.queryByText(/Período: 01\/01\/2025/)).not.toBeInTheDocument();
  });
});
describe("Cartões gerenciais", () => {
  it("formata valor, comparação, seta e direção desfavorável sem depender da cor", () => {
    mount(
      <ManagementIndicator
        indicator={{ key: "expenses", kind: "money", current: "1125", compared: "1000", variation: "12.5" }}
        compare="previous"
        onDetail={vi.fn()}
      />,
    );
    expect(screen.getByText(/R\$\s*1.125,00/)).toBeVisible();
    expect(screen.getByText("↑ 12,5% sobre o período anterior")).toBeVisible();
    expect(screen.getByText("Aumento de custo — desfavorável")).toBeVisible();
    expect(screen.getByText(/Comparado: R\$\s*1.000,00/)).toBeVisible();
  });
  it("mostra sem comparação e respeita kind percentual e contagem", () => {
    mount(
      <>
        <ManagementIndicator
          indicator={{ key: "margin", kind: "percent", current: "12.5", compared: null, variation: null }}
          compare="last_year"
          onDetail={vi.fn()}
        />
        <ManagementIndicator
          indicator={{ key: "doses_sold", kind: "count", current: "1000", compared: "1200", variation: "-16.67" }}
          compare="last_year"
          onDetail={vi.fn()}
        />
      </>,
    );
    expect(screen.getByText("Sem comparação")).toBeVisible();
    expect(screen.getByText("12,5%")).toBeVisible();
    expect(screen.getByText("1.000")).toBeVisible();
    expect(screen.getByText("↓ 16,67% sobre o mesmo período do ano anterior")).toBeVisible();
  });
});
