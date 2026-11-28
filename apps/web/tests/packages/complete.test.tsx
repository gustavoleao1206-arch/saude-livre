import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { PackageDetailPage } from "@/features/packages/catalog";
import { PatientPackages, PackageStatementContent } from "@/features/packages/statement";
import { PackageStatementPrintPage } from "@/features/packages/print-statement";
import { PackageReportsPage, ReportContent, DemandContent } from "@/features/packages/reports";
import { PatientDetailPage } from "@/features/patients/detail";
import { createPackagesMock } from "@/mocks/packages/data";
import { packageReadControls } from "@/mocks/packages/reads";
import { applicationsStore, resetApplicationsStore } from "@/mocks/applications/store";
import { getCommerceStore, commerceMockControls } from "@/mocks/commerce/store";
import { createAppointmentsMock, makeAppointmentsStore, resetAppointmentsMocks } from "@/mocks/appointments/data";
import { installBrowserMocks } from "../browser-mocks";
import { reset, admin, reception, payer, cid } from "../commerce/fixtures";
import { setupPackage, packageSale } from "./fixtures";
const calls = vi.hoisted(() => ({ push: vi.fn(), statement: vi.fn(), report: vi.fn(), demand: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pacotes", useRouter: () => ({ push: calls.push }) }));
vi.mock("@/features/packages/data", async () => {
  const { createPackagesMock } = await import("@/mocks/packages/data");
  return {
    createPackagesData: (s: C.SessionContext) => {
      const api = createPackagesMock(s);
      return {
        ...api,
        statement: (person: string, unit: string) => {
          calls.statement(person, unit);
          return api.statement(person, unit);
        },
        report: (q: C.PackageReportQuery) => {
          calls.report(q);
          return api.report(q);
        },
        demand: (q: C.PackageDemandQuery) => {
          calls.demand(q);
          return api.demand(q);
        },
      };
    },
  };
});
vi.mock("@/features/catalog/data", async () => ({
  createCatalogData: (await import("@/mocks/supplies/catalog")).createCatalogMock,
}));
vi.mock("@/features/patients/data", async () => ({
  createPatientsData: (await import("@/mocks/patients/data")).createPatientsMock,
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  reset();
  resetApplicationsStore();
  resetAppointmentsMocks();
  packageReadControls.appointments = undefined;
  packageReadControls.reads.length = 0;
  vi.clearAllMocks();
});
const mount = (node: ReactNode, session = admin()) =>
  render(<SessionProvider session={session}>{node}</SessionProvider>);
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
it("salva só as condições em nova versão, conserva histórico e duplica com nome novo", async () => {
  const { pack } = await setupPackage();
  mount(<PackageDetailPage id={pack.id} />);
  await userEvent.click(await screen.findByRole("button", { name: "Nova versão (composição e condições)" }));
  await userEvent.click(await screen.findByLabelText("Sem prazo"));
  change("Prazo de uso (meses)", "12");
  await userEvent.click(screen.getByLabelText(admin().units[1]!.name));
  await userEvent.click(screen.getByRole("button", { name: "Salvar nova versão" }));
  await screen.findByRole("heading", { name: "Versão 2" });
  const saved = getCommerceStore(admin()).packages.find((p) => p.id === pack.id)!;
  expect(saved.current.usageMonths).toBe(12);
  expect(saved.current.units[0]?.id).toBe(admin().units[1]!.id);
  expect(saved.versions[1]?.usageMonths).toBeNull();
  expect(screen.getAllByText(/12 meses/).length).toBeGreaterThan(0);
  await userEvent.click(screen.getByRole("button", { name: "Duplicar" }));
  change("Nome do novo pacote", "Cópia comercial");
  await userEvent.click(screen.getByRole("button", { name: "Duplicar pacote" }));
  await waitFor(() => expect(calls.push).toHaveBeenCalled());
  const copy = getCommerceStore(admin()).packages.find((p) => p.name === "Cópia comercial")!;
  expect(copy.current.usageMonths).toBe(12);
  expect(copy.current.units).toEqual(saved.current.units);
});
it("resumo comercial independe de sales.read e explica vacina e pacote sem preço", async () => {
  const { pack } = await setupPackage();
  const s = { ...admin(), permissions: ["packages.read"] as C.PermissionCode[], networkPermissions: [] };
  const view = mount(<PackageDetailPage id={pack.id} />, s);
  expect(await screen.findByText(/R\$\s60,00.*20%/)).toBeVisible();
  expect(screen.getByText(/Soma dos avulsos/)).toHaveTextContent("300,00");
  view.unmount();
  getCommerceStore(admin()).prices = [];
  mount(<PackageDetailPage id={pack.id} />, s);
  await screen.findByText(/Falta o preço avulso/);
  expect(screen.getByText(/Preço do pacote:/)).toHaveTextContent("Preço não cadastrado");
  expect(screen.getByText(/Desconto:/)).toHaveTextContent("Indisponível");
});
it("mock recusa versão igual, unidade inválida e nome duplicado", async () => {
  const { api, pack } = await setupPackage();
  await expect(api.createVersion(pack.id, { version: pack.version, items: pack.current.items })).rejects.toMatchObject({
    code: "validation_failed",
  });
  await expect(
    api.createVersion(pack.id, { version: pack.version, items: pack.current.items, unitIds: [cid(999)] }),
  ).rejects.toMatchObject({ problem: { errors: [{ path: "unitIds.0", message: expect.any(String) }] } });
  await expect(api.duplicate(pack.id, { name: pack.name })).rejects.toMatchObject({ code: "package.name_duplicate" });
});
async function statementFixture() {
  const f = await packageSale();
  const data = await f.api.statement(payer().id, f.sale.unitId);
  return { ...f, data, p: data.items[0]! };
}
it("extrato lê vendas sem mudar o estado, calcula prazo pela versão vendida e mantém prazo após nova versão", async () => {
  const { api, sale, pack, doses } = await packageSale();
  const store = getCommerceStore(admin());
  store.packages.find((p) => p.id === pack.id)!.versions[0]!.usageMonths = 12;
  const before = structuredClone(store);
  const original = await api.statement(payer().id, sale.unitId);
  expect(original.items[0]?.usableUntil).toBe("2027-11-14");
  expect(original.items[0]?.contracted).toBe(3);
  expect(original.items[0]?.toReceive).toBe("240.00");
  expect(store).toEqual(before);
  await api.createVersion(pack.id, { version: pack.version, items: pack.current.items, usageMonths: 1 });
  expect((await api.statement(payer().id, sale.unitId)).items[0]?.usableUntil).toBe("2027-11-14");
  expect(doses).toHaveLength(3);
});
it("extrato limita unidades pelo mesmo CNPJ e marca vencidas sem perder o saldo", async () => {
  const f = await packageSale();
  const s = admin();
  const same = s.units.find((u) => u.id !== f.sale.unitId && u.legalEntityId === f.sale.legalEntityId)!;
  const other = s.units.find((u) => u.legalEntityId !== f.sale.legalEntityId)!;
  const v = getCommerceStore(s).packages.find((p) => p.id === f.pack.id)!.versions[0]!;
  v.units = [same, other].map(({ id, name }) => ({ id, name }));
  v.usageMonths = 1;
  commerceMockControls.now = "2027-01-15T15:00:00Z";
  expect((await f.api.statement(payer().id, same.id)).items[0]?.doses.every((d) => d.expired)).toBe(true);
  expect((await f.api.statement(payer().id, same.id)).items[0]?.available).toBe(3);
  expect((await f.api.statement(payer().id, other.id)).items).toHaveLength(0);
});
it("topo mostra contratado, aplicado, disponível, valores, retorno e detalhes de cada aplicação", async () => {
  const { p } = await statementFixture();
  p.applied = 1;
  p.available = 2;
  p.paid = "240.00";
  p.toReceive = "0.00";
  p.nextReturn = { kind: "scheduled", at: "2026-12-14T14:00:00Z", unit: p.soldUnit };
  p.doses[0]!.status = "applied";
  p.doses[0]!.application = {
    applicationId: cid(601),
    appliedAt: "2026-11-14T14:00:00Z",
    dose: "D1",
    unit: p.soldUnit,
    lot: { id: cid(602), number: "LOTE-EXEMPLO" },
    professional: { userId: cid(603), name: "Profissional Exemplo" },
  };
  mount(<PackageStatementContent items={[p]} personId={payer().id} />);
  expect(screen.getByText("Contratadas").nextSibling).toHaveTextContent("3");
  expect(screen.getByText("Aplicadas").nextSibling).toHaveTextContent("1");
  expect(screen.getByText("Disponíveis").nextSibling).toHaveTextContent("2");
  expect(screen.getByText(/Próximo retorno/)).toHaveTextContent("14/12/2026, 11:00");
  expect(screen.getByText(/Lote LOTE-EXEMPLO/)).toBeVisible();
  expect(screen.getByText(/Profissional: Profissional Exemplo/)).toBeVisible();
  expect(screen.getByRole("table")).toHaveAccessibleName(`Doses de ${p.packageName}`);
});
it("retorno previsto, prazo vencido e ações por perfil", async () => {
  const { p } = await statementFixture();
  p.usableUntil = "2026-12-14";
  p.doses[0]!.expired = true;
  const view = mount(<PackageStatementContent items={[p]} personId={payer().id} />, reception());
  expect(screen.getByText(/Próximo retorno/)).toHaveTextContent("sem agendamento");
  expect(screen.getByText("Vencido")).toBeVisible();
  expect(screen.getByText(/Prazo de uso:/)).toHaveTextContent("até 14/12/2026");
  expect(screen.getAllByRole("link", { name: "Agendar dose" })).toHaveLength(2);
  expect(screen.queryByRole("link", { name: "Registrar aplicação" })).not.toBeInTheDocument();
  expect(screen.getAllByRole("link", { name: "Agendar dose" })[0]).toHaveAttribute(
    "href",
    expect.stringContaining("entitlementId="),
  );
  view.unmount();
  mount(<PackageStatementContent items={[p]} personId={payer().id} />, {
    ...admin(),
    permissions: ["applications.write"],
    networkPermissions: [],
  });
  expect(screen.getAllByRole("link", { name: "Registrar aplicação" })).toHaveLength(2);
  expect(screen.queryByRole("link", { name: "Agendar dose" })).not.toBeInTheDocument();
});
it("aba Meus pacotes só consulta ao abrir; desaparece sem permissão", async () => {
  await packageSale();
  const view = mount(<PatientDetailPage id={payer().id} />, reception());
  const tab = await screen.findByRole("tab", { name: "Meus pacotes" });
  expect(calls.statement).not.toHaveBeenCalled();
  await userEvent.click(tab);
  await screen.findByText("Contratadas");
  expect(calls.statement).toHaveBeenCalled();
  view.unmount();
  mount(<PatientDetailPage id={payer().id} />, { ...admin(), permissions: ["patients.read"], networkPermissions: [] });
  await screen.findByRole("tab", { name: "Cadastro" });
  expect(screen.queryByRole("tab", { name: "Meus pacotes" })).not.toBeInTheDocument();
});
it("impressão mostra só nome, doses e aviso, sem CPF nem ações", async () => {
  await packageSale();
  mount(<PackageStatementPrintPage personId={payer().id} />);
  await screen.findByText("Este documento não é nota fiscal");
  expect(screen.getByRole("heading", { name: "Extrato de pacotes" })).toBeVisible();
  expect(document.body.textContent).not.toContain(payer().cpf);
  expect(document.body.textContent).not.toMatch(/CPF|\*\*\*\.\d{3}/);
  expect(screen.queryByRole("link", { name: "Agendar dose" })).not.toBeInTheDocument();
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  await userEvent.click(screen.getByRole("button", { name: "Imprimir extrato" }));
  await waitFor(() => expect(print).toHaveBeenCalled());
  expect(document.querySelector(".commerce-receipt")).toHaveTextContent("Este documento não é nota fiscal");
  fireEvent(window, new Event("afterprint"));
  print.mockRestore();
});
it("estado vazio e autorização do extrato", async () => {
  mount(<PatientPackages personId={payer().id} />);
  await screen.findByText("Nenhum pacote nesta unidade.");
  await expect(
    createPackagesMock({ ...admin(), permissions: [], networkPermissions: [] }).statement(
      payer().id,
      admin().activeUnitId!,
    ),
  ).rejects.toMatchObject({ code: "access.forbidden" });
});
it("relatório usa período máximo, cartões e CRM sem nomes de pessoas", async () => {
  await packageSale();
  const api = createPackagesMock(admin());
  const q = { unitId: admin().activeUnitId!, from: "2026-11-01", to: "2026-11-30" };
  const r = await api.report(q);
  expect(r.sold.packages).toBe(1);
  expect(r.sold.total).toBe("240.00");
  expect(r.doses.pending).toBe(3);
  const view = mount(<ReportContent report={r} />);
  expect(screen.getByRole("link", { name: "Ver na lista de contatos do CRM" })).toHaveAttribute("href", "/crm");
  expect(screen.getAllByRole("table")).toHaveLength(2);
  expect(document.body.textContent).not.toContain(payer().fullName);
  view.unmount();
  mount(<PackageReportsPage />);
  change("De", "2020-01-01");
  change("Até", "2026-11-30");
  await userEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
  expect(screen.getByRole("alert")).toHaveTextContent(String(C.PACKAGE_REPORT_MAX_DAYS));
  await expect(api.report({ ...q, from: "2020-01-01" })).rejects.toMatchObject({ code: "validation_failed" });
});
it("relatório aceita reports.read isolado e demanda aceita stock.read", async () => {
  const finance = { ...admin(), permissions: ["reports.read"] as C.PermissionCode[], networkPermissions: [] };
  const view = mount(<PackageReportsPage />, finance);
  await screen.findByText("Pacotes vendidos");
  view.unmount();
  mount(<PackageReportsPage demand />, { ...finance, permissions: ["stock.read"] });
  await screen.findByRole("table", { name: "Demanda para compras por vacina" });
  expect(screen.getByRole("option", { name: "Todas as minhas" })).toBeInTheDocument();
});
it("demanda destaca a falta e discrimina estoque por unidade", () => {
  const s = admin();
  const d: C.PackageDemand = {
    from: "2026-11-01",
    to: "2026-11-30",
    unitIds: [s.activeUnitId!],
    items: [
      {
        vaccineId: cid(991),
        vaccineName: "Vacina sintética",
        toDeliver: { packages: 3, single: 1 },
        scheduled: 5,
        stock: [{ unitId: s.activeUnitId!, unitName: s.units[0]!.name, available: 2 }],
        missingForScheduled: 3,
      },
    ],
  };
  mount(<DemandContent demand={d} />);
  expect(screen.getByText("Faltam 3 doses")).toHaveClass("text-danger");
  expect(screen.getByText(`${s.units[0]!.name}: 2`)).toBeVisible();
});

it("extrato cruza aplicação e agenda e relatório diferencia aplicadas, agendadas e pendentes", async () => {
  const f = await packageSale();
  const s = admin();
  const personId = payer().id;
  const applicationApi = (await import("@/mocks/applications/data")).createApplicationsData(s);
  applicationsStore.entitlements = structuredClone(f.doses);
  applicationsStore.patients[0]!.personId = personId;
  applicationsStore.vaccines[0]!.id = f.doses[0]!.vaccineId;
  const a = await applicationApi.apply({
    unitId: f.sale.unitId,
    entitlementId: f.doses[0]!.id,
    lotId: applicationsStore.lots[0]!.lotId,
    dose: "D1",
    route: "intramuscular",
    site: "left_deltoid",
    screeningVersion: 1,
    screening: applicationsStore.screening.questions.map((q) => ({ questionId: q.id, answer: "no" })),
  });
  const agenda = makeAppointmentsStore(s, () => new Date("2026-11-14T15:00:00Z"));
  agenda.patients[0]!.id = personId;
  agenda.vaccines[0]!.id = f.doses[1]!.vaccineId;
  agenda.entitlements = structuredClone(f.doses);
  const slot = await createAppointmentsMock(s, agenda).create({
    unitId: f.sale.unitId,
    patientId: personId,
    startsAt: "2026-11-16T14:00:00Z",
    items: [{ entitlementId: f.doses[1]!.id }],
  });
  packageReadControls.appointments = agenda;
  const p = (await f.api.statement(personId, f.sale.unitId)).items[0]!;
  expect(p.applied).toBe(1);
  expect(p.available).toBe(2);
  expect(p.nextReturn).toMatchObject({ kind: "scheduled", at: slot.startsAt });
  expect(p.doses[0]!.application).toMatchObject({
    appliedAt: a.applied.at,
    unit: a.unit,
    lot: { number: a.lot.number },
    professional: { name: a.applied.name },
  });
  const r = await f.api.report({
    unitId: f.sale.unitId,
    from: "2026-11-01",
    to: "2026-11-30",
    vaccineId: f.doses[0]!.vaccineId,
  });
  expect(r.doses).toEqual({ applied: 1, scheduled: 1, pending: 1, expired: 0 });
  const d = await f.api.demand({ unitId: f.sale.unitId, from: "2026-11-01", to: "2026-11-30" });
  expect(d.items[0]!.toDeliver.packages).toBe(2);
  expect(d.items[0]!.scheduled).toBe(1);
});
it("filtros de pacote e vacina são enviados à fachada e recusa intervalo invertido", async () => {
  const f = await packageSale();
  mount(<PackageReportsPage />);
  change("De", "2026-11-01");
  change("Até", "2026-11-30");
  await userEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
  await screen.findByRole("option", { name: f.pack.name });
  change("Pacote", f.pack.id);
  change("Vacina", f.doses[0]!.vaccineId);
  await userEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
  await waitFor(() =>
    expect(calls.report).toHaveBeenCalledWith(
      expect.objectContaining({ packageId: f.pack.id, vaccineId: f.doses[0]!.vaccineId }),
    ),
  );
  change("Até", "2026-10-01");
  await userEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
  expect(screen.getByText(`Informe um período de 1 a ${C.PACKAGE_REPORT_MAX_DAYS} dias.`)).toBeVisible();
});
