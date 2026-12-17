import { createRequire } from "node:module";
import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { PackageReportsPage, PackageDemandPage } from "@/features/packages/reports";
import { PackageProvider } from "@/features/packages/rollout";
import { PackageReview } from "@/features/purchases/suggestions/package-review";

const calls = vi.hoisted(() => ({
  report: vi.fn(),
  demand: vi.fn(),
  transfer: vi.fn(),
  catalog: vi.fn(),
  csv: vi.fn(),
  save: vi.fn(),
  pathname: "/pacotes/relatorios",
}));
vi.mock("next/navigation", () => ({ usePathname: () => calls.pathname, useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/features/packages/data", () => ({
  createPackagesData: () => ({ report: calls.report, demand: calls.demand }),
}));
vi.mock("@/features/stock/data", () => ({ createStockData: () => ({ transferSuggestions: calls.transfer }) }));
vi.mock("@/features/reports/data", async (original) => ({
  ...(await original<typeof import("@/features/reports/data")>()),
  createReportsData: () => ({ catalog: calls.catalog, exportCsv: calls.csv }),
  saveReportCsv: calls.save,
}));
const session = getMockSession();
const unitId = session.activeUnitId!;
const other = session.units.find((u) => u.id !== unitId)!;
const today = C.localDateTimeOf(new Date(), session.units.find((u) => u.id === unitId)!.timezone).date;
const vaccineId = "70000000-0000-4000-8000-000000000001";
const packageId = "70000000-0000-4000-8000-000000000002";
const another = "70000000-0000-4000-8000-000000000003";
const input = { unitId, vaccineId, from: today, to: C.addDays(today, 14) };
const day = { scheduled: 8, reserved: 2, fromFreeStock: 3, missing: 3, fromOrders: 1, projectedMissing: 2 };
const totals = { ...day, firstShortage: today, firstProjectedShortage: today, withoutDate: 2 };
function demand({ from, to, unitId: location }: C.PackageDemandQuery) {
  const id = location ?? unitId;
  const unitName = "Unidade de teste";
  return C.PackageDemandSchema.parse({
    from,
    to,
    unitIds: location ? [id] : [id, other.id],
    items: [
      {
        vaccineId,
        vaccineName: "Vacina A",
        toDeliver: { packages: 7, single: 3 },
        scheduled: 8,
        stock: [{ unitId: id, unitName, available: 3 }],
        missingForScheduled: 3,
        coverage: { ...totals, units: [{ ...totals, unitId: id, unitName, days: [{ ...day, date: today }] }] },
      },
    ],
  });
}
const counts = { applied: 4, pending: 6, scheduled: 2, expired: 0 };
const half = { applied: 2, pending: 3, scheduled: 1, expired: 0 };
const row = { sold: 1, total: "100.00", received: "20.00", toReceive: "80.00", doses: half };
function report(q: C.PackageReportQuery) {
  return C.PackageReportSchema.parse({
    ...q,
    packageId: q.packageId ?? null,
    vaccineId: q.vaccineId ?? null,
    sold: { packages: 2, total: "200.00", received: "40.00", toReceive: "160.00" },
    doses: counts,
    toCall: { people: 3, doses: 4 },
    byPackage: [
      { packageId, packageName: "Plano A", ...row },
      { packageId: another, packageName: "Plano B", ...row },
    ],
    byVaccine: [{ vaccineId, vaccineName: "Vacina A", doses: counts }],
  });
}
function catalog(ids = [unitId, other.id]) {
  return {
    items: ["packages", "package-demand"].map((code) => ({ code, unitIds: [unitId, other.id], exportUnitIds: ids })),
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  calls.report.mockImplementation(async (query) => report(query));
  calls.demand.mockImplementation(async (query) => demand(query));
  calls.catalog.mockResolvedValue(catalog());
  calls.csv.mockResolvedValue({ fileName: "demanda.csv", blob: new Blob(["total\n3"]) });
  const offer = {
    vaccineId,
    canRequest: true,
    to: { unitId },
    from: { unitId: other.id, unitName: "Origem", surplus: 1 },
    doses: 5,
    lots: [{ doses: 5, expiresOn: today }],
  };
  calls.transfer.mockResolvedValue({
    today,
    crossEntityEnabled: false,
    items: [
      { ...offer, crossEntity: true },
      { ...offer, canRequest: false },
      { ...offer, lots: [{ doses: 5, expiresOn: C.addDays(today, -1) }] },
      offer,
    ],
  });
});
function mount(isDemand = true, current = session) {
  calls.pathname = isDemand ? "/pacotes/demanda" : "/pacotes/relatorios";
  return render(
    <SessionProvider session={current}>
      <PackageProvider units={[unitId]}>
        <main>{isDemand ? <PackageDemandPage /> : <PackageReportsPage />}</main>
      </PackageProvider>
    </SessionProvider>,
  );
}
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
it("explica 8 − 2 − 3, separa a projeção, limita remanejamento e leva somente os filtros a Compras", async () => {
  mount();
  await screen.findByText("Faltam 3 doses");
  expect(calls.demand).toHaveBeenCalledTimes(1);
  expect(calls.transfer).not.toHaveBeenCalled();
  expect(screen.getByText(/Primeira falta possível/)).toHaveTextContent("Vacina A");
  await userEvent.click(await button(/Ver cálculo de Vacina A/));
  expect(screen.getByText(/8 agendadas − 2 com reserva válida − 3 cobertas/)).toHaveTextContent(
    "3 doses sem cobertura atual.",
  );
  expect(screen.getByText(/Falta projetada de/)).toHaveTextContent("2 doses");
  expect(screen.getByText(/Previsão separada/)).toHaveTextContent("2 doses sem agendamento");
  expect(screen.getByRole("table", { name: /Cobertura diária/ })).toBeVisible();
  expect(await screen.findAllByText("Origem · até 1 dose")).toHaveLength(1);
  expect(calls.transfer).toHaveBeenCalledWith({ vaccineId, toUnitId: unitId, horizonDays: 30 });
  const link = screen.getByRole("link", { name: /Revisar em Compras/ });
  const url = new URL(link.getAttribute("href")!, "https://local.invalid");
  expect(url.pathname).toEqual("/compras/sugestao");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    origem: "pacotes",
    unitId,
    vaccineId,
    from: today,
    to: C.addDays(today, 29),
    coverageDays: "30",
  });
});
it("aplica janelas inclusivas, mantém filtros e exporta somente a última consulta aplicada", async () => {
  mount();
  await screen.findByText("Faltam 3 doses");
  change("Vacina", vaccineId);
  for (const n of [7, 15, 30, 60]) {
    await userEvent.click(await button(`${n} dias`));
    await screen.findByText("Faltam 3 doses");
    expect(calls.demand).toHaveBeenCalledWith({ vaccineId, unitId, from: today, to: C.addDays(today, n - 1) });
    expect(screen.getByLabelText("Até")).toHaveValue(C.addDays(today, n - 1));
  }
  change("Até", C.addDays(today, -1));
  await userEvent.click(await button("Aplicar filtros"));
  expect(await screen.findByRole("alert")).toHaveTextContent(/Escolha um período/);
  await userEvent.click(await button("Baixar CSV (Excel)"));
  expect(calls.csv).toHaveBeenCalledWith("package-demand", {
    unitIds: unitId,
    vaccineId,
    from: today,
    to: C.addDays(today, 59),
    groupBy: "vaccine",
  });
  expect(calls.save).toHaveBeenCalledTimes(1);
  const print = screen.getByRole("link", { name: /Imprimir ou salvar/ }).getAttribute("href");
  expect(print).toContain("to=" + C.addDays(today, 59));
  expect(print).toContain("vaccineId=" + vaccineId);
  expect(screen.getByText(/Limite de 30 por hora por pessoa/)).toBeVisible();
});
it("a resposta agregada só permite exportar se todas as unidades da consulta estiverem liberadas", async () => {
  calls.catalog.mockResolvedValue(catalog([unitId]));
  mount();
  await screen.findByText("Faltam 3 doses");
  change("Unidade", "");
  await userEvent.click(await button("Aplicar filtros"));
  expect(await button("Baixar CSV (Excel)")).toBeDisabled();
  expect(await button("Imprimir ou salvar em PDF")).toBeDisabled();
  expect(calls.csv).not.toHaveBeenCalled();
});
it("acesso exclusivo às vendas não pesquisa remanejamento, compras nem exportações", async () => {
  mount(true, { ...session, permissions: ["sales.read"], networkPermissions: [] });
  await userEvent.click(await button(/Ver cálculo/));
  expect(calls.transfer).not.toHaveBeenCalled();
  expect(calls.catalog).not.toHaveBeenCalled();
  expect(screen.queryByRole("link", { name: /Revisar em Compras/ })).not.toBeInTheDocument();
});
it("separa resultado e posição de hoje, compara com tabela e filtra ao selecionar a barra", async () => {
  mount(false);
  await screen.findByRole("heading", { name: "Resultado do período" });
  expect(screen.getByRole("heading", { name: "Pendências de hoje" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Ver retornos no CRM" })).toHaveAttribute("href", "/crm?origem=pacotes");
  expect(screen.getByRole("table", { name: "Relatório por pacote" })).toBeVisible();
  expect(screen.getByRole("table", { name: "Relatório por vacina" })).toBeVisible();
  await userEvent.click(await button("Aplicadas"));
  await userEvent.click(await button("Filtrar por Plano A, 2 doses"));
  await waitFor(() => expect(calls.report).toHaveBeenCalledWith(expect.objectContaining({ unitId, packageId })));
  change("Agrupar o arquivo por", "vaccine");
  await userEvent.click(await button("Baixar CSV (Excel)"));
  expect(calls.csv).toHaveBeenCalledWith(
    "packages",
    expect.objectContaining({ unitIds: unitId, packageId, groupBy: "vaccine" }),
  );
});
it("Compras revalida a agenda ao abrir e ao atualizar, sem gerar operação", async () => {
  render(
    <SessionProvider session={session}>
      <PackageReview {...input} />
    </SessionProvider>,
  );
  await screen.findByText("Falta para a agenda de 3 doses");
  expect(calls.demand).toHaveBeenCalledWith(input);
  const covered = demand(input);
  const unit = covered.items[0]!.coverage!.units[0]!;
  unit.missing = 0;
  calls.demand.mockResolvedValueOnce(covered);
  await userEvent.click(await button("Atualizar demanda"));
  expect(await screen.findByRole("status")).toHaveTextContent(/já está coberta/);
  expect(calls.demand).toHaveBeenCalledTimes(2);
});
it("Compras ignora outra unidade e não envia filtros inválidos", () => {
  render(
    <SessionProvider session={session}>
      <PackageReview {...input} unitId={other.id} />
      <PackageReview {...input} to={C.addDays(today, -1)} />
    </SessionProvider>,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(/inválidos/);
  expect(calls.demand).not.toHaveBeenCalled();
});

const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run: (element: Element, options: object) => Promise<{ violations: unknown[] }>;
};
it.each([false, true])("axe com a área nova e a memória expandida (demanda=%s)", async (isDemand) => {
  const { container } = mount(isDemand);
  await button("Baixar CSV (Excel)");
  if (isDemand) {
    await userEvent.click(await button(/Ver cálculo/));
    await screen.findByText("Excedente para revisão");
  }
  const result = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
  expect(result.violations).toEqual([]);
});
