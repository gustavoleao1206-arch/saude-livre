import { createRequire } from "node:module";
import { beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { PackageReportsPage, PackageDemandPage } from "@/features/packages/reports";
import { ProblemError, problemFromCode } from "@/lib/api/problem";

const calls = vi.hoisted(() => ({
  report: vi.fn(),
  demand: vi.fn(),
  catalog: vi.fn(),
  csv: vi.fn(),
  save: vi.fn(),
  pathname: "/pacotes/relatorios",
}));
vi.mock("next/navigation", () => ({ usePathname: () => calls.pathname, useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/features/packages/data", () => ({
  createPackagesData: () => ({ report: calls.report, demand: calls.demand }),
}));
vi.mock("@/features/reports/data", async (original) => ({
  ...(await original<typeof import("@/features/reports/data")>()),
  createReportsData: () => ({ catalog: calls.catalog, exportCsv: calls.csv }),
  saveReportCsv: calls.save,
}));
const session = getMockSession();
const unitId = session.activeUnitId!;
const otherUnit = session.units.find((unit) => unit.id !== unitId)!;
const packageId = "70000000-0000-4000-8000-000000000001";
const vaccineId = "70000000-0000-4000-8000-000000000002";
const doses = { applied: 1, pending: 2, scheduled: 3, expired: 0 };
const report = C.PackageReportSchema.parse({
  unitId,
  from: "2026-11-01",
  to: "2026-11-30",
  packageId: null,
  vaccineId: null,
  sold: { packages: 2, total: "200.00", received: "100.00", toReceive: "100.00" },
  doses,
  toCall: { people: 1, doses: 2 },
  byPackage: [
    {
      packageId,
      packageName: "Pacote sintético",
      sold: 2,
      total: "200.00",
      received: "100.00",
      toReceive: "100.00",
      doses,
    },
  ],
  byVaccine: [{ vaccineId, vaccineName: "Vacina sintética", doses }],
});
const demand = C.PackageDemandSchema.parse({
  from: "2026-11-01",
  to: "2026-11-30",
  unitIds: [unitId],
  items: [
    {
      vaccineId,
      vaccineName: "Vacina sintética",
      toDeliver: { packages: 3, single: 1 },
      scheduled: 5,
      stock: [{ unitId, unitName: "Unidade sintética", available: 2 }],
      missingForScheduled: 3,
    },
  ],
});
function catalog(exportUnitIds = [unitId, otherUnit.id]) {
  // O catálogo pode conter menos unidades que a sessão: "Todas as minhas" deve respeitá-lo.
  return {
    items: ["packages", "package-demand"].map((code) => ({ code, unitIds: [unitId, otherUnit.id], exportUnitIds })),
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  calls.pathname = "/pacotes/relatorios";
  calls.report.mockResolvedValue(report);
  calls.demand.mockResolvedValue(demand);
  calls.catalog.mockResolvedValue(catalog());
  calls.csv.mockResolvedValue({ fileName: "sintetico.csv", blob: new Blob(["total\n2"]) });
});
function mount(demand = false, current = session) {
  calls.pathname = demand ? "/pacotes/demanda" : "/pacotes/relatorios";
  return render(
    <SessionProvider session={current}>
      <main>{demand ? <PackageDemandPage /> : <PackageReportsPage />}</main>
    </SessionProvider>,
  );
}
async function ready(demand = false) {
  await screen.findByRole("table", { name: demand ? "Demanda para compras por vacina" : "Relatório por pacote" });
}
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
async function apply() {
  await userEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
}
it("Recepção sem reports.read vê Relatórios, indicadores e as duas tabelas na mesma moldura", async () => {
  const reception = getMockSession("recepcao");
  expect(reception.permissions).not.toContain("reports.read");
  mount(false, reception);
  await ready();
  expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  const nav = within(screen.getByRole("navigation", { name: "Pacotes" }));
  expect(nav.getByRole("link", { name: "Relatórios" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("table", { name: "Relatório por vacina" })).toBeVisible();
  expect(screen.getByText("Pacotes vendidos").nextSibling).toHaveTextContent("2");
  expect(screen.getByText("Total vendido").nextSibling).toHaveTextContent(/200,00/);
  expect(screen.getByRole("link", { name: "Ver na lista de contatos do CRM" })).toHaveAttribute("href", "/crm");
  const today = C.localDateTimeOf(
    new Date(),
    reception.units.find((u) => u.id === reception.activeUnitId)!.timezone,
  ).date;
  expect(screen.getByLabelText("De")).toHaveValue(`${today.slice(0, 7)}-01`);
  expect(screen.getByLabelText("Até")).toHaveValue(
    new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10),
  );
});
it.each(["sales.read", "reports.read"] as const)("unidades adicionais exigem %s na rede", async (permission) => {
  const view = mount(false, { ...session, permissions: [permission], networkPermissions: [] });
  await ready();
  expect(within(screen.getByLabelText("Unidade")).getAllByRole("option")).toHaveLength(1);
  view.unmount();
  mount(false, { ...session, permissions: [permission], networkPermissions: [permission] });
  await ready();
  expect(within(screen.getByLabelText("Unidade")).getAllByRole("option")).toHaveLength(session.units.length);
});
it.each(["packages.read", "stock.read"] as const)("%s isolado não abre Relatórios", (permission) => {
  mount(false, { ...session, permissions: [permission], networkPermissions: ["reports.read"] });
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(calls.report).not.toHaveBeenCalled();
});
it("envia filtros do relatório à fachada e mantém as opções ao exibir o vazio", async () => {
  mount();
  await ready();
  change("De", "2026-11-01");
  change("Até", "2026-11-28");
  change("Unidade", otherUnit.id);
  change("Pacote", packageId);
  change("Vacina", vaccineId);
  calls.report.mockImplementation(async (query: C.PackageReportQuery) =>
    query.packageId ? { ...report, byPackage: [], byVaccine: [] } : report,
  );
  await apply();
  await screen.findByText("Nenhum resultado para os filtros.");
  expect(calls.report).toHaveBeenCalledWith({
    from: "2026-11-01",
    to: "2026-11-28",
    unitId: otherUnit.id,
    packageId,
    vaccineId,
  });
  expect(screen.getByRole("option", { name: "Pacote sintético" })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Vacina sintética" })).toBeInTheDocument();
});
it.each([false, true])("exportação oculta sem reports.export (demanda=%s)", async (isDemand) => {
  mount(isDemand, { ...session, permissions: ["sales.read"], networkPermissions: [] });
  await ready(isDemand);
  expect(screen.queryByRole("button", { name: "Baixar CSV (Excel)" })).not.toBeInTheDocument();
  expect(screen.queryByText(/Imprimir ou salvar/)).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Agrupar o arquivo por")).not.toBeInTheDocument();
  expect(calls.catalog).not.toHaveBeenCalled();
});
it.each([false, true])("falha no catálogo esconde exportação e preserva consulta (demanda=%s)", async (isDemand) => {
  calls.catalog.mockRejectedValue(new Error("Indisponível"));
  mount(isDemand);
  await ready(isDemand);
  await waitFor(() => expect(calls.catalog).toHaveBeenCalled());
  expect(screen.queryByText(/Baixar CSV|Imprimir ou salvar/)).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Agrupar o arquivo por")).not.toBeInTheDocument();
});
it.each([false, true])(
  "exportação desabilitada com motivo para unidades sem autorização (demanda=%s)",
  async (isDemand) => {
    calls.catalog.mockResolvedValue(catalog([unitId]));
    mount(isDemand);
    await ready(isDemand);
    change("Unidade", isDemand ? "" : otherUnit.id);
    await apply();
    const button = await screen.findByRole("button", { name: "Baixar CSV (Excel)" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription("Você não tem permissão para exportar em todas as unidades escolhidas.");
    expect(screen.getByRole("button", { name: "Imprimir ou salvar em PDF" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Imprimir ou salvar em PDF" })).toHaveAccessibleDescription(
      /Você não tem permissão/,
    );
  },
);
it.each(["package", "vaccine"])(
  "CSV e impressão dos relatórios usam filtros aplicados e agrupamento %s",
  async (groupBy) => {
    mount();
    await ready();
    await screen.findByLabelText("Agrupar o arquivo por");
    expect(screen.getByLabelText("Agrupar o arquivo por")).toHaveValue("package");
    change("De", "2026-11-01");
    change("Até", "2026-11-28");
    change("Unidade", otherUnit.id);
    change("Pacote", packageId);
    change("Vacina", vaccineId);
    change("Agrupar o arquivo por", groupBy);
    await apply();
    await ready();
    change("De", "2026-10-01");
    change("Unidade", unitId);
    change("Pacote", "");
    change("Vacina", "");
    change("Agrupar o arquivo por", groupBy === "package" ? "vaccine" : "package");
    await userEvent.click(screen.getByRole("button", { name: "Baixar CSV (Excel)" }));
    await screen.findByText("Arquivo gerado. A exportação fica registrada na auditoria.");
    const query = { from: "2026-11-01", to: "2026-11-28", unitIds: otherUnit.id, packageId, vaccineId, groupBy };
    expect(calls.csv).toHaveBeenCalledExactlyOnceWith("packages", query);
    expect(calls.save).toHaveBeenCalledWith(
      expect.objectContaining({ fileName: "sintetico.csv", blob: expect.any(Blob) }),
    );
    const print = screen.getByRole("link", { name: "Imprimir ou salvar em PDF (nova aba)" });
    expect(print).toHaveAttribute("target", "_blank");
    expect(print).toHaveAttribute("rel", "noopener noreferrer");
    const url = new URL(print.getAttribute("href")!, "https://local.test");
    expect(url.pathname).toBe("/relatorios/pacotes/imprimir");
    expect(Object.fromEntries(url.searchParams)).toEqual(query);
  },
);
it.each([false, true])(
  "CSV da demanda usa unidade ou Todas as minhas do catálogo (%s), inclusive exportação de rede",
  async (all) => {
    mount(true, { ...session, permissions: ["stock.read"], networkPermissions: ["reports.export"] });
    await ready(true);
    change("De", "2026-11-01");
    change("Até", "2026-11-28");
    change("Vacina", vaccineId);
    change("Unidade", all ? "" : unitId);
    await apply();
    await ready(true);
    change("Vacina", "");
    change("Até", "2026-12-01");
    await userEvent.click(screen.getByRole("button", { name: "Baixar CSV (Excel)" }));
    await screen.findByText("Arquivo gerado. A exportação fica registrada na auditoria.");
    const query = {
      from: "2026-11-01",
      to: "2026-11-28",
      unitIds: all ? [unitId, otherUnit.id].join(",") : unitId,
      vaccineId,
      groupBy: "vaccine",
    };
    expect(calls.csv).toHaveBeenCalledExactlyOnceWith("package-demand", query);
    const url = new URL(
      screen.getByRole("link", { name: /Imprimir ou salvar/ }).getAttribute("href")!,
      "https://local.test",
    );
    expect(url.pathname).toBe("/relatorios/demanda-para-compras/imprimir");
    expect(Object.fromEntries(url.searchParams)).toEqual(query);
  },
);
it.each([false, true])("bloqueia clique duplo e apresenta limite por hora (demanda=%s)", async (isDemand) => {
  let reject!: (reason: unknown) => void;
  calls.csv.mockReturnValue(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  mount(isDemand);
  await ready(isDemand);
  const button = await screen.findByRole("button", { name: "Baixar CSV (Excel)" });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(screen.getByRole("button", { name: "Gerando CSV…" })).toBeDisabled();
  expect(calls.csv).toHaveBeenCalledOnce();
  await act(async () => reject(new ProblemError(problemFromCode("report.export_limit_reached"))));
  expect(screen.getByRole("alert")).toHaveTextContent("Você chegou ao limite de exportações desta hora.");
  expect(screen.getByRole("button", { name: "Baixar CSV (Excel)" })).toBeEnabled();
  expect(calls.save).not.toHaveBeenCalled();
});
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run: (element: Element, options: object) => Promise<{ violations: unknown[] }>;
};
it.each([false, true])("aba sem violações estruturais de axe (demanda=%s)", async (isDemand) => {
  const { container } = mount(isDemand);
  await ready(isDemand);
  await screen.findByRole("button", { name: "Baixar CSV (Excel)" });
  expect((await axe.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
});
