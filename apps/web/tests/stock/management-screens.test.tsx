import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { createStockMock } from "@/mocks/supplies/stock";
import * as facade from "@/features/stock/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { AlertsPage } from "@/features/stock/management/alerts";
import { AlertRulesPage } from "@/features/stock/management/rules";
import { RoutinesPage } from "@/features/stock/management/routines";
import { ScheduledReportsPage, ScheduledReportPage } from "@/features/stock/management/reports";
import { DailySummary } from "@/features/stock/management/daily-summary";
import { alertHref } from "@/features/stock/center/alert-href";
import { StockPage } from "@/features/stock/shared";
import { installBrowserMocks } from "../browser-mocks";
import { admin, unitId } from "./fixtures";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
  window.history.replaceState(null, "", "/estoque/alertas/regras");
});
afterEach(() => vi.restoreAllMocks());
function mount(ui: ReactNode, session = admin(), api = createStockMock(session)) {
  vi.spyOn(facade, "createStockData").mockReturnValue(api);
  return render(<SessionProvider session={session}>{ui}</SessionProvider>);
}
it("navegação inclui cinco destinos e marca somente a regra atual", () => {
  mount(<StockPage title="Teste">Conteúdo</StockPage>);
  const nav = within(screen.getByRole("navigation", { name: "Estoque" }));
  for (const [name, path] of [
    ["Alertas", "/alertas"],
    ["Histórico", "/historico"],
    ["Relatórios programados", "/relatorios-programados"],
    ["Regras dos alertas", "/alertas/regras"],
    ["Rotinas automáticas", "/rotinas"],
  ])
    expect(nav.getByRole("link", { name })).toHaveAttribute("href", `/estoque${path}`);
  expect(nav.getByRole("link", { name: "Regras dos alertas" })).toHaveAttribute("aria-current", "page");
  expect(nav.getByRole("link", { name: "Alertas" })).not.toHaveAttribute("aria-current");
});
function alert(kind: C.StockAlertKind, priority: C.StockAlertPriority): C.StockAlert {
  return {
    kind,
    priority,
    severity: C.stockAlertSeverityOf(priority),
    key: C.stockAlertKeyOf(kind, unitId, supplyId(101)),
    unitId,
    unitName: "Unidade sintética",
    message: C.STOCK_ALERT_KIND_LABELS[kind],
    entityType: "vaccine",
    entityId: supplyId(101),
    dueOn: null,
  };
}
it("central conta, agrupa e filtra prioridades, tipos e unidades; oferece o link e o vazio", async () => {
  const api = createStockMock(admin());
  const spy = vi
    .spyOn(api, "alerts")
    .mockResolvedValue({ items: [alert("out_of_stock", "critical"), alert("above_maximum", "medium")] });
  mount(<AlertsPage />, admin(), api);
  await screen.findByRole("button", { name: "Crítico · 1" });
  expect(screen.getByRole("heading", { name: "Crítico" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Médio" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Estoque zerado" })).toHaveAttribute(
    "href",
    `/estoque/atual?vacina=${supplyId(101)}`,
  );
  await userEvent.click(screen.getByRole("button", { name: "Crítico · 1" }));
  expect(screen.queryByRole("link", { name: "Estoque acima do máximo" })).not.toBeInTheDocument();
  await userEvent.selectOptions(screen.getByLabelText("Tipo"), "above_maximum");
  expect(screen.getByText("Nenhum alerta com estes filtros")).toBeVisible();
  await userEvent.selectOptions(screen.getByLabelText("Prioridade"), "medium");
  expect(screen.getByRole("link", { name: "Estoque acima do máximo" })).toBeVisible();
  await userEvent.selectOptions(screen.getByLabelText("Unidade"), "");
  await waitFor(() => expect(spy).toHaveBeenLastCalledWith({ unitId: undefined }));
  expect(screen.queryByRole("button", { name: /enviar/i })).not.toBeInTheDocument();
});
it("F · abre histórico de validade na unidade do lote e mantém o acesso após a resolução", async () => {
  const api = createStockMock(admin());
  const balance = (await api.balances({ unitId })).items[0]!;
  const { lot } = balance;
  const entry = {
    ...alert("lot_expiring", "high"),
    entityType: "lot" as const,
    entityId: lot.id,
    dueOn: lot.expiresOn,
  };
  vi.spyOn(api, "alerts")
    .mockResolvedValueOnce({ items: [entry] })
    .mockResolvedValue({ items: [] });
  const source = vi
    .spyOn(api, "balances")
    .mockResolvedValue({ items: [{ ...balance, onHand: 0, available: 0, blocked: 0, reserved: 0 }], nextCursor: null });
  const history = vi.spyOn(api, "movements").mockResolvedValue({
    items: [
      {
        id: supplyId(7090),
        unitId,
        unitName: balance.unitName,
        lot,
        kind: "consume",
        onHandDelta: -1,
        blockedDelta: 0,
        reservedDelta: 0,
        recorded: { name: "Equipe de teste", userId: supplyId(7089), at: "2026-11-13T14:30:00Z" },
        note: null,
        reason: null,
        receiptId: null,
        blockId: null,
        inventoryId: null,
        requestId: null,
        reversesId: null,
      },
    ],
    nextCursor: null,
  });
  mount(<AlertsPage />, admin(), api);
  await userEvent.click(await screen.findByRole("button", { name: "Histórico do lote" }));
  expect(await screen.findByText(/Equipe de teste/)).toBeVisible();
  expect(source).toHaveBeenCalledWith(
    expect.objectContaining({ unitId, includeEmpty: "true", expiringWithinDays: 90 }),
  );
  expect(history).toHaveBeenCalledWith(expect.objectContaining({ unitId, lotId: lot.id }));
  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.getByRole("button", { name: "Atualizar alertas" }));
  expect(await screen.findByText("Nenhum alerta com estes filtros")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Histórico de validade" }));
  await userEvent.selectOptions(await screen.findByLabelText("Lotes vencidos ou a vencer em até 90 dias"), lot.id);
  expect(await screen.findByText(/Saldo zerado/)).toBeVisible();
  expect(await screen.findByText(/Equipe de teste/)).toBeVisible();
});
it("erros permitem tentar de novo e carregamento mostra esqueleto", async () => {
  const api = createStockMock(admin());
  vi.spyOn(api, "alerts").mockRejectedValueOnce(new Error()).mockResolvedValue({ items: [] });
  mount(<AlertsPage />, admin(), api);
  expect(screen.getByRole("status", { name: "Carregando dados" })).toBeVisible();
  await userEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
  expect(await screen.findByText("Nenhum alerta com estes filtros")).toBeVisible();
});
it("sem stock.read a página não consulta a fachada", () => {
  const session = { ...admin(), permissions: [] };
  const api = createStockMock(session);
  const spy = vi.spyOn(api, "alerts");
  mount(<AlertsPage />, session, api);
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(spy).not.toHaveBeenCalled();
});
it("regras travadas não editam e os avisos apontam para o interruptor correto", async () => {
  mount(<AlertRulesPage />);
  const locked = await screen.findByRole("row", { name: "Lote em recolhimento" });
  expect(within(locked).getByText("Travado")).toBeVisible();
  expect(within(locked).queryByRole("button")).not.toBeInTheDocument();
  const notification = screen.getByRole("row", { name: "Conferência do estoque do dia pendente" });
  expect(within(notification).getByRole("link")).toHaveAttribute("href", "/configuracoes/avisos");
  await userEvent.click(within(notification).getByRole("button"));
  expect(within(screen.getByRole("dialog")).queryByLabelText("Ligado")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
it("edita prioridade e valida o limite pelo contrato antes de salvar", async () => {
  const api = createStockMock(admin());
  const spy = vi.spyOn(api, "updateAlertRule");
  mount(<AlertRulesPage />, admin(), api);
  await userEvent.click(await screen.findByRole("button", { name: "Editar Previsão de ruptura" }));
  const dialog = within(screen.getByRole("dialog"));
  await userEvent.selectOptions(dialog.getByLabelText("Prioridade"), "critical");
  fireEvent.change(dialog.getByLabelText("Avisar quando faltar em até"), { target: { value: "61" } });
  await userEvent.click(dialog.getByRole("button", { name: "Salvar" }));
  expect(await dialog.findByText("Informe um valor entre 1 e 60.")).toBeVisible();
  expect(spy).not.toHaveBeenCalled();
  fireEvent.change(dialog.getByLabelText("Avisar quando faltar em até"), { target: { value: "" } });
  await userEvent.click(dialog.getByRole("button", { name: "Salvar" }));
  await waitFor(() =>
    expect(spy).toHaveBeenCalledWith("rupture_forecast", { enabled: true, priority: "critical", threshold: null }),
  );
  expect(await screen.findByText("Regra Previsão de ruptura salva.")).toBeVisible();
});
it("desligar exige confirmação e erros da API aparecem no campo", async () => {
  const api = createStockMock(admin());
  const spy = vi.spyOn(api, "updateAlertRule").mockRejectedValueOnce(
    new ProblemError(
      problemFromCode("validation_failed", {
        errors: [{ path: "priority", message: "Prioridade recusada pelo servidor" }],
      }),
    ),
  );
  mount(<AlertRulesPage />, admin(), api);
  await userEvent.click(await screen.findByRole("button", { name: "Editar Estoque zerado" }));
  const dialog = within(screen.getByRole("dialog"));
  await userEvent.click(dialog.getByLabelText("Ligado"));
  expect(dialog.getByText("Os alertas deste tipo deixam de aparecer na central e no painel do estoque.")).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Salvar" }));
  expect(spy).not.toHaveBeenCalled();
  await userEvent.click(dialog.getByLabelText("Confirmo que quero desligar este tipo de alerta"));
  await userEvent.click(dialog.getByRole("button", { name: "Salvar" }));
  expect(await dialog.findByText("Prioridade recusada pelo servidor")).toBeVisible();
  expect(dialog.getByLabelText("Prioridade")).toHaveAttribute("aria-invalid", "true");
  await userEvent.click(dialog.getByRole("button", { name: "Salvar" }));
  expect(await screen.findByText("Regra Estoque zerado salva.")).toBeVisible();
});
it("regras sem canManage são somente leitura e ocultam tipos de custo", async () => {
  mount(<AlertRulesPage />, getMockSession("aplicador"));
  expect(await screen.findByText("Só o gestor da rede muda as regras")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Editar/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("row", { name: "Aumento do custo de compra" })).not.toBeInTheDocument();
});
it("rotinas agrupam as 12 entradas e reprocessam apenas após confirmação", async () => {
  const api = createStockMock(admin());
  const spy = vi.spyOn(api, "runRoutine");
  mount(<RoutinesPage />, admin(), api);
  await screen.findByRole("heading", { name: "Diárias" });
  expect(screen.getAllByRole("article")).toHaveLength(12);
  expect(screen.getByText(/horário de America/)).toHaveTextContent("não enviam nada");
  await userEvent.click(screen.getByRole("button", { name: "Reprocessar Análise diária de vencimentos" }));
  expect(spy).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toHaveTextContent("Roda agora o período 13/11/2026");
  await userEvent.click(screen.getByRole("button", { name: "Confirmar reprocessamento" }));
  expect(await screen.findByText("Análise diária de vencimentos: Concluída.")).toHaveAttribute("role", "status");
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Reprocessar Análise diária de vencimentos" })).not.toBeInTheDocument(),
  );
  expect(screen.getAllByText("Contagens por unidade").length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: /enviar/i })).not.toBeInTheDocument();
});
it("rotinas mostram o conflito stock.routine_done pelo texto do problema", async () => {
  const api = createStockMock(admin());
  vi.spyOn(api, "runRoutine").mockRejectedValue(new ProblemError(problemFromCode("stock.routine_done")));
  mount(<RoutinesPage />, admin(), api);
  await userEvent.click(await screen.findByRole("button", { name: "Reprocessar Análise diária de vencimentos" }));
  await userEvent.click(screen.getByRole("button", { name: "Confirmar reprocessamento" }));
  expect(await screen.findByText(C.problemCodeInfo("stock.routine_done").message)).toBeVisible();
});
it("falha exibe o código e a próxima tentativa no fuso da rotina; terceiro erro pede reprocessamento", async () => {
  const api = createStockMock(admin());
  const data = await api.routines();
  const run = {
    ...(await api.runRoutine("daily_expiry")),
    status: "failed" as const,
    errorCode: "stock.synthetic_failure",
    nextAttemptAt: "2026-11-13T15:15:00Z",
    requestedBy: null,
  };
  data.items[0]!.lastRun = run;
  data.items[1]!.lastRun = {
    ...run,
    routine: "daily_critical_stock",
    id: supplyId(9001),
    attempt: 3,
    nextAttemptAt: null,
  };
  vi.spyOn(api, "routines").mockResolvedValue(data);
  mount(<RoutinesPage />, admin(), api);
  expect(await screen.findByText("Nova tentativa automática às 12:15")).toBeVisible();
  expect(screen.getByText("Use Reprocessar")).toBeVisible();
  expect(screen.getAllByText("Falhou (código stock.synthetic_failure)")).toHaveLength(2);
});
it("rotinas somente leitura não oferecem reprocessamento e antes das 6h explicam o horário", async () => {
  suppliesMockControls.now = "2026-11-13T08:00:00Z";
  mount(<RoutinesPage />, getMockSession("aplicador"));
  expect(await screen.findByText("Só o gestor da rede reprocessa as rotinas.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Reprocessar/ })).not.toBeInTheDocument();
  expect(screen.getAllByText("Ainda não é hora: roda a partir das 6h").length).toBeGreaterThan(0);
});
it("relatórios vazios explicam quando serão gerados", async () => {
  mount(<ScheduledReportsPage />);
  expect(
    await screen.findByText(
      "Nenhum relatório ainda: o semanal sai na segunda-feira e os mensais no dia 1, a partir das 6h.",
    ),
  ).toBeVisible();
});
it("lista de relatórios filtra por tipo e abre o detalhe", async () => {
  const api = createStockMock(admin());
  const run = await api.runRoutine("weekly_stock_report");
  const spy = vi.spyOn(api, "scheduledReports");
  mount(<ScheduledReportsPage />, admin(), api);
  expect(await screen.findByRole("link", { name: "Abrir Relatório semanal de estoque" })).toHaveAttribute(
    "href",
    `/estoque/relatorios-programados/${run.reportId}`,
  );
  await userEvent.selectOptions(screen.getByLabelText("Tipo de relatório"), "monthly_losses");
  await waitFor(() => expect(spy).toHaveBeenLastCalledWith({ kind: "monthly_losses", cursor: undefined, limit: 20 }));
});
it("relatório mostra totais, formatação, avisos, impressão e download real do blob", async () => {
  const api = createStockMock(admin());
  const run = await api.runRoutine("weekly_stock_report");
  const report = await api.scheduledReport(run.reportId!);
  vi.spyOn(api, "scheduledReport").mockResolvedValue({
    ...report,
    columns: [
      { key: "label", label: "Vacina", type: "text", cost: false },
      { key: "amount", label: "Valor", type: "money", cost: true },
      { key: "pct", label: "Margem", type: "percent", cost: false },
    ],
    rows: [
      { label: "Sintética", amount: "1234.50", pct: 12.5 },
      { label: "Sem valor", amount: null, pct: null },
    ],
    totals: { amount: "1234.50" },
    unitsHidden: true,
  });
  const blob = new Blob(["csv"]);
  const exportSpy = vi.spyOn(api, "exportScheduledReport").mockResolvedValue({ blob, fileName: "relatorio.csv" });
  const create = vi.fn().mockReturnValue("blob:synthetic");
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.download).toBe("relatorio.csv");
  });
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  mount(<ScheduledReportPage id={run.reportId!} />, admin(), api);
  await screen.findByText("Total");
  expect(screen.getByText("12,5 %")).toBeVisible();
  expect(screen.getAllByText(/1.234,50/)).toHaveLength(2);
  expect(screen.getByText("Algumas unidades ficaram de fora porque você não tem acesso a elas.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Imprimir" }));
  expect(print).toHaveBeenCalledOnce();
  await userEvent.click(screen.getByRole("button", { name: "Baixar CSV" }));
  expect(await screen.findByText("Download do CSV iniciado.")).toHaveAttribute("aria-live", "polite");
  expect(exportSpy).toHaveBeenCalledWith(run.reportId);
  expect(create).toHaveBeenCalledWith(blob);
  expect(click).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: /enviar/i })).not.toBeInTheDocument();
});
it("sem custos ou reports.export o relatório omite custos e não oferece CSV", async () => {
  const run = await createStockMock(admin()).runRoutine("weekly_stock_report");
  mount(<ScheduledReportPage id={run.reportId!} />, getMockSession("aplicador"));
  expect(
    await screen.findByText("As colunas de custo não aparecem porque você não tem acesso aos custos."),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Baixar CSV" })).not.toBeInTheDocument();
  expect(screen.queryByText(/R\$/)).not.toBeInTheDocument();
});
it("limite de exportação é anunciado pelo texto da API", async () => {
  const api = createStockMock(admin());
  const run = await api.runRoutine("weekly_stock_report");
  vi.spyOn(api, "exportScheduledReport").mockRejectedValue(
    new ProblemError(problemFromCode("report.export_limit_reached", { detail: "Limite atingido. Tente mais tarde." })),
  );
  mount(<ScheduledReportPage id={run.reportId!} />, admin(), api);
  await userEvent.click(await screen.findByRole("button", { name: "Baixar CSV" }));
  expect(await screen.findByText("Limite atingido. Tente mais tarde.")).toHaveAttribute("role", "status");
});
it("resumo antes das rotinas e depois delas usa números, links e faltantes da API", async () => {
  const api = createStockMock(admin());
  const initial = await api.dailySummary({ unitId });
  const view = render(
    <DailySummary state={{ data: initial, loading: false, reload: vi.fn() }} timezone="America/Maceio" />,
  );
  expect(screen.getByText("O resumo do dia sai depois das 6h, quando as rotinas rodarem.")).toBeVisible();
  await api.runRoutine("daily_expiry");
  await api.runRoutine("daily_critical_stock");
  const summary = await api.dailySummary({ unitId });
  view.rerender(<DailySummary state={{ data: summary, loading: false, reload: vi.fn() }} timezone="America/Maceio" />);
  expect(screen.getByText(summary.text!)).toBeVisible();
  expect(screen.getByText("Atualizado às 12:00")).toBeVisible();
  expect(screen.getByText(/Ainda não rodaram hoje:/)).toHaveTextContent(C.STOCK_ROUTINE_CATALOG.daily_integrity.label);
  expect(screen.getByRole("link", { name: /Vacinas com estoque crítico/ })).toHaveAttribute("href", "/estoque/atual");
  expect(screen.getByRole("link", { name: /Doses que vencem em 30 dias/ })).toHaveAttribute("href", "/estoque/lotes");
});
it.each([
  ["out_of_stock", "vaccine", "/estoque/atual?vacina="],
  ["rupture_forecast", "vaccine", "/estoque/atual?vacina="],
  ["above_maximum", "vaccine", "/estoque/atual?vacina="],
  ["package_coverage_gap", "vaccine", "/estoque/atual?vacina="],
  ["no_movement", "vaccine", "/estoque/atual?vacina="],
  ["margin_below_target", "vaccine", "/estoque/atual?vacina="],
  ["reservation_inconsistent", "balance", "/estoque/lotes#"],
  ["purchase_overdue", "purchase_order", "/compras/"],
  ["acquisition_cost_increase", "receipt", "/estoque/recebimentos/"],
] as const)("link do novo alerta %s", (kind, entityType, base) => {
  expect(alertHref({ kind, entityType, entityId: supplyId(101) })).toBe(base + supplyId(101));
  if (entityType === "vaccine")
    expect(alertHref({ kind, entityType, entityId: supplyId(101), vaccineId: supplyId(102) })).toBe(
      base + supplyId(102),
    );
});

it("execuções paginam e o filtro inicia uma consulta nova", async () => {
  const api = createStockMock(admin());
  const run = await api.runRoutine("daily_expiry");
  const spy = vi.spyOn(api, "routineRuns").mockImplementation(async (query) => ({
    items: [{ ...run, id: query?.cursor ? supplyId(9012) : supplyId(9011), attempt: query?.cursor ? 2 : 1 }],
    nextCursor: query?.cursor || query?.routine ? null : "proxima-pagina",
  }));
  mount(<RoutinesPage />, admin(), api);
  await userEvent.click(await screen.findByRole("button", { name: "Carregar mais" }));
  await waitFor(() =>
    expect(spy).toHaveBeenLastCalledWith({ routine: undefined, cursor: "proxima-pagina", limit: 20 }),
  );
  await userEvent.selectOptions(screen.getByLabelText("Rotina"), "daily_expiry");
  await waitFor(() => expect(spy).toHaveBeenLastCalledWith({ routine: "daily_expiry", cursor: undefined, limit: 20 }));
  expect(screen.queryByRole("button", { name: "Carregar mais" })).not.toBeInTheDocument();
});
it("relatórios paginam sem repetir linhas e removem a página anterior ao filtrar", async () => {
  const api = createStockMock(admin());
  await api.runRoutine("weekly_stock_report");
  const row = (await api.scheduledReports({})).items[0]!;
  vi.spyOn(api, "scheduledReports").mockImplementation(async (query) => ({
    items: query?.kind ? [] : query?.cursor ? [row, { ...row, id: supplyId(9013), label: "Segundo relatório" }] : [row],
    nextCursor: query?.cursor || query?.kind ? null : "pagina-2",
  }));
  mount(<ScheduledReportsPage />, admin(), api);
  await userEvent.click(await screen.findByRole("button", { name: "Carregar mais" }));
  expect(await screen.findByRole("link", { name: "Abrir Segundo relatório" })).toBeVisible();
  expect(screen.getAllByRole("link", { name: "Abrir Relatório semanal de estoque" })).toHaveLength(1);
  await userEvent.selectOptions(screen.getByLabelText("Tipo de relatório"), "monthly_losses");
  await screen.findByText(/Nenhum relatório ainda:/);
  expect(screen.queryByRole("link", { name: "Abrir Segundo relatório" })).not.toBeInTheDocument();
});
it("resultado de reprocessamento com falha é anunciado sem inventar explicação", async () => {
  const api = createStockMock(admin());
  const list = await api.routines();
  const run = await api.runRoutine("daily_expiry");
  vi.spyOn(api, "routines").mockResolvedValue(list);
  vi.spyOn(api, "runRoutine").mockResolvedValue({ ...run, status: "failed", errorCode: "routine.test_failed" });
  mount(<RoutinesPage />, admin(), api);
  await userEvent.click(await screen.findByRole("button", { name: "Reprocessar Análise diária de vencimentos" }));
  await userEvent.click(screen.getByRole("button", { name: "Confirmar reprocessamento" }));
  expect(
    await screen.findByText("Análise diária de vencimentos: Falhou (código routine.test_failed)."),
  ).toHaveAttribute("role", "status");
});
it("resumo completo inclui os seis destinos e não mostra rotinas faltantes", async () => {
  const api = createStockMock(admin());
  for (const routine of C.STOCK_ROUTINES.filter((r) => C.STOCK_ROUTINE_CATALOG[r].cadence === "daily"))
    await api.runRoutine(routine);
  const data = await api.dailySummary({});
  render(<DailySummary state={{ data, loading: false, reload: vi.fn() }} timezone="America/Maceio" />);
  expect(screen.queryByText(/Ainda não rodaram hoje:/)).not.toBeInTheDocument();
  for (const [label, href] of [
    ["Compras recomendadas", "/compras/sugestao"],
    ["Transferências pendentes", "/estoque/transferencias"],
    ["Vacinas que podem faltar em 7 dias", "/estoque/atual"],
    ["Problemas na conferência de integridade", "/estoque/rotinas"],
  ]) {
    expect(screen.getByRole("link", { name: new RegExp(label!) })).toHaveAttribute("href", href);
  }
});

it("resumo da unidade abre pendências, validade e transferências com filtros, sem mostrar uma unidade anterior ao recarregar", async () => {
  const api = createStockMock(admin());
  for (const routine of C.STOCK_ROUTINES.filter((r) => C.STOCK_ROUTINE_CATALOG[r].cadence === "daily"))
    await api.runRoutine(routine);
  const data = await api.dailySummary({ unitId });
  const props = { unit: unitId, timezone: "America/Maceio" };
  const view = render(<DailySummary {...props} state={{ data, loading: false, reload: vi.fn() }} />);
  expect(screen.getByRole("link", { name: /Doses que vencem em 30 dias/ })).toHaveAttribute(
    "href",
    `/estoque/lotes?unidade=${unitId}&faixa=d0_7,d8_15,d16_30`,
  );
  expect(screen.getByRole("link", { name: /Transferências pendentes/ })).toHaveAttribute(
    "href",
    `/estoque/transferencias?unidade=${unitId}&abertas=1`,
  );
  expect(screen.getByRole("link", { name: /Vacinas que podem faltar em 7 dias/ })).toHaveAttribute(
    "href",
    `/estoque/assistente?unidade=${unitId}&pergunta=rupture_7d`,
  );
  view.rerender(<DailySummary {...props} state={{ data, loading: true, reload: vi.fn() }} />);
  expect(screen.queryByText(data.text!)).not.toBeInTheDocument();
});
