import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { PackageStatementContent } from "@/features/packages/statement";
import { PackageJourneyPage } from "@/features/packages/journey";
import { usePackageWorkspace } from "@/features/packages/rollout";
import { journeyOf, progressText, doseState } from "@/features/packages/journey-model";
import { packageJourneys } from "@/features/packages/journey-data";
import { DeskProvider } from "@/features/sales/rollout";
import { searchDesk } from "@/features/sales/desk-model";
import { contactGroups } from "@/features/crm/package-contacts";
import { applicationsStore, resetApplicationsStore } from "@/mocks/applications/store";
import { createApplicationsData, processOfficialRecords } from "@/mocks/applications/data";
import { createCrmMock } from "@/mocks/crm/data";
import { SessionProvider } from "@/lib/session/session-provider";
import { mockJourney } from "@/mocks/packages/journey";
import { getCommerceStore } from "@/mocks/commerce/store";
import { installBrowserMocks } from "../browser-mocks";
import { admin, reset, cid, payer } from "../commerce/fixtures";
import { packageSale } from "./fixtures";
import { UsePackageDose } from "@/features/packages/use-package-dose";

vi.mock("@/features/sales/data", async () => ({
  createSalesData: (await import("@/mocks/commerce/sales")).createSalesMock,
}));
vi.mock("@/features/applications/data", async () => ({
  createApplicationsData: (await import("@/mocks/applications/data")).createApplicationsData,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/pacotes/vendidos", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/features/packages/rollout", () => ({
  usePackageWorkspace: vi.fn(() => true),
  usePackageView: () => ({ enabled: true, available: true, toggle: vi.fn() }),
}));
vi.mock("@/features/packages/journey-data", () => ({ packageJourneys: vi.fn() }));
vi.mock("@/features/sales/desk-model", async (original) => ({
  ...(await original<typeof import("@/features/sales/desk-model")>()),
  searchDesk: vi.fn(),
}));

beforeAll(installBrowserMocks);
beforeEach(() => {
  reset();
  resetApplicationsStore();
  vi.clearAllMocks();
  vi.mocked(packageJourneys).mockImplementation((session, query) =>
    mockJourney(session, { ...query, unitId: session.activeUnitId }),
  );
});
function mount(session = admin()) {
  return render(
    <SessionProvider session={session}>
      <PackageJourneyPage />
    </SessionProvider>,
  );
}
it("cada dose aparece uma vez e o saldo inclui as reservas", async () => {
  const { sale } = await packageSale();
  const detail = (await mockJourney(admin(), { unitId: sale.unitId, saleItemId: sale.items[0]!.id })).detail!;
  const p = detail.statement,
    dose = p.doses[0]!;
  const application: C.PatientPackageDose["application"] = {
    appliedAt: "2026-11-14T14:00:00Z",
    applicationId: cid(100),
    unit: p.soldUnit,
    dose: "D1",
    lot: { id: cid(102), number: "L1" },
    professional: { name: "Equipe sintética", userId: cid(101) },
  };
  const scheduled = { appointmentId: cid(103), unit: p.soldUnit, startsAt: "2026-12-12T12:00:00Z" };
  const progress = journeyOf([
    { ...dose, status: "applied", application },
    { ...dose, status: "applied", application },
    { ...dose, status: "reserved", scheduled },
    dose,
    dose,
  ]);
  expect(progress.applied).toHaveLength(2);
  expect(progress.available).toBe(3);
  expect(progress.unscheduled).toHaveLength(2);
  expect(progress.next?.scheduled?.appointmentId).toBe(scheduled.appointmentId);
  expect(
    progressText({ contracted: 5, applied: 2, scheduled: 1, unscheduled: 2, review: 0, expired: 0, cancelled: 0 }),
  ).toBe("2 de 5 doses aplicadas · 1 agendada · 2 a agendar");
  expect(doseState({ ...dose, status: "applied" })).toBe("review");
  expect(doseState({ ...dose, status: "cancelled", expired: true })).toBe("cancelled");
  expect(doseState({ ...dose, status: "scheduled", scheduled, expired: true })).toBe("expired");
  expect(doseState({ ...dose, status: "reserved" })).toBe("review");
});
it("abre a ficha, mantém o filtro ao sair por Escape e agenda pelo direito original", async () => {
  const { sale, doses } = await packageSale();
  mount();
  const search = screen.getByLabelText(/Buscar por paciente/);
  await userEvent.click(screen.getByRole("button", { name: "Localizar paciente" }));
  expect(search).toHaveFocus();
  fireEvent.change(search, { target: { value: "#" + sale.number } });
  const open = await screen.findByRole("button", { name: /Abrir ficha/ });
  await userEvent.click(open);
  const dialog = within(await screen.findByRole("dialog"));
  await dialog.findByText(/0 de 3 doses aplicadas/);
  expect(dialog.getByText(/3 a utilizar/)).toBeVisible();
  expect(dialog.getByText("A receber").nextSibling).toHaveTextContent("240,00");
  const href = dialog.getAllByRole("link", { name: "Agendar dose" })[0]!.getAttribute("href");
  expect(href).toContain("entitlementId=" + doses[0]!.id);
  expect(href).not.toContain(payer().id);
  expect(dialog.queryByRole("link", { name: "Usar dose do pacote" })).toBeNull();
  await userEvent.click(dialog.getByText("Condições contratadas"));
  const financial = within(await dialog.findByRole("region", { name: "Valores da venda de origem" }));
  await financial.findByText(/Preço contratado do pacote/);
  expect(financial.getByText("Em aberto").nextSibling).toHaveTextContent("240,00");
  expect(financial.getByText("Devolvido").nextSibling).toHaveTextContent("0,00");
  await userEvent.keyboard("{Escape}");
  expect(search).toHaveValue("#" + sale.number);
  expect(getCommerceStore(admin()).sales.filter((s) => s.id === sale.id)).toHaveLength(1);
});
it("nega a fila sem acesso a pacientes ou a vendas, sem consultar a API", () => {
  for (const permission of ["patients.read", "sales.read"] as const) {
    const session = admin();
    const page = mount({
      ...session,
      permissions: session.permissions.filter((p) => p !== permission),
      networkPermissions: [],
    });
    expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
    page.unmount();
  }
  expect(packageJourneys).not.toHaveBeenCalled();
});
it("diferencia indisponibilidade de nenhum resultado e permite tentar novamente", async () => {
  vi.mocked(packageJourneys).mockRejectedValueOnce(new Error("offline"));
  mount();
  const retry = await screen.findByRole("button", { name: /recarregar/i });
  expect(screen.queryByText(/Ainda não há/)).not.toBeInTheDocument();
  await userEvent.click(retry);
  await screen.findByText("Ainda não há pacotes vendidos nesta unidade");
  await userEvent.click(screen.getByRole("button", { name: /Prazo próximo/ }));
  await screen.findByText("Nenhum pacote corresponde à consulta");
  await userEvent.click(screen.getByRole("button", { name: "Ver todos" }));
  await screen.findByText("Ainda não há pacotes vendidos nesta unidade");
});
it("agrupa somente o contato comum aos beneficiários e preserva os canais autorizados", async () => {
  const session = admin();
  const items = (
    await createCrmMock(session).contactList({ unitId: session.activeUnitId!, list: "purchased", origin: "package" })
  ).items;
  const a = items[0]!,
    b = items[1]!;
  expect(a.lines.map((l) => l.group)).not.toContain("influenza");
  const groups = contactGroups([a, { ...b, contact: a.contact, channels: ["whatsapp"] }]);
  expect(groups).toHaveLength(1);
  expect(groups[0]!.channels).toEqual(["whatsapp"]);
  expect(contactGroups([a, b])).toHaveLength(2);
});
it("oferece o direito vigente no caixa e omite os vencidos ou consumidos", async () => {
  const { doses, sale } = await packageSale();
  const rights: C.SaleContext["entitlements"] = doses.map((d, i) => ({
    id: d.id,
    vaccineId: d.vaccineId,
    vaccineName: d.vaccineName,
    saleItemId: d.saleItemId,
    saleId: sale.id,
    saleNumber: sale.number,
    paid: true,
    status: i === 2 ? "applied" : "pending",
    package: { ...d.package!, expired: i === 1 },
  }));
  const view = render(
    <SessionProvider session={admin()}>
      <UsePackageDose rights={rights} personId={payer().id} />
    </SessionProvider>,
  );
  await userEvent.click(screen.getByText("Usar dose do pacote"));
  expect(screen.getAllByRole("link", { name: "Agendar dose" })).toHaveLength(1);
  expect(screen.getByRole("link", { name: "Abrir sala" }).getAttribute("href")).toContain(doses[0]!.id);
  view.unmount();
  vi.mocked(usePackageWorkspace).mockReturnValueOnce(false);
  render(
    <SessionProvider session={admin()}>
      <UsePackageDose rights={rights} personId={payer().id} />
    </SessionProvider>,
  );
  expect(screen.queryByText("Usar dose do pacote")).toBeNull();
});

it.each([
  { fiscal: "rejected", rnds: "confirmed", fiscalLabel: "Rejeitada", rndsLabel: "Confirmado pela RNDS" },
  { fiscal: "authorized", rnds: "error", fiscalLabel: "Autorizada", rndsLabel: "Com erro" },
  { fiscal: "queued", rnds: "pending", fiscalLabel: "Na fila", rndsLabel: "Aguardando" },
])(
  "reconcilia as consultas sem repetir a venda quando fiscal=$fiscal, RNDS=$rnds",
  async ({ fiscal, rnds, fiscalLabel, rndsLabel }) => {
    const { sale } = await packageSale();
    const asOf = "2026-11-14T15:00:00Z";
    const integration = (state: string) => ({
      id: cid(999),
      state,
      attempts: 1,
      updated: asOf,
      next: null,
      deadline: null,
      attention: state === "error" || state === "rejected",
      kind: null,
    });
    const result = C.SalesDeskPageSchema.parse({
      today: 1,
      open: 1,
      room: 0,
      issues: 1,
      total: 1,
      asOf,
      rows: [
        {
          id: sale.id,
          at: asOf,
          name: "Ana Exemplo",
          items: "Pacote",
          number: sale.number,
          appointment: null,
          status: sale.status,
          payment: sale.paymentStatus,
          billing: sale.billing,
          total: sale.total,
          balance: sale.total,
          doses: 3,
          applied: 1,
          waiting: 0,
          planned: 2,
          fiscal: integration(fiscal),
          rnds: integration(rnds),
        },
      ],
    });
    const store = getCommerceStore(admin());
    const snapshot = JSON.stringify([store.sales, store.entitlements, store.movements]);
    vi.mocked(searchDesk).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(result);
    render(
      <SessionProvider session={admin()}>
        <DeskProvider units={[sale.unitId]}>
          <PackageJourneyPage />
        </DeskProvider>
      </SessionProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: /Abrir ficha/ }));
    const dialog = within(await screen.findByRole("dialog"));
    await dialog.findByText(/Não foi possível conferir as integrações/);
    expect(dialog.queryByRole("link", { name: /NFS-e/ })).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: /recarregar/i }));
    expect(await dialog.findByRole("link", { name: "NFS-e · " + fiscalLabel })).toHaveAttribute(
      "href",
      "/fiscal/" + cid(999),
    );
    expect(dialog.getByRole("link", { name: "RNDS · " + rndsLabel })).toHaveAttribute("href", "/aplicacoes/envios");
    expect(searchDesk).toHaveBeenCalledTimes(2);
    expect(JSON.stringify([store.sales, store.entitlements, store.movements])).toBe(snapshot);
  },
);

it("a unidade com acesso apenas ao saldo não vê valores nem agenda em duplicidade", async () => {
  const { sale } = await packageSale();
  const original = (await mockJourney(admin(), { unitId: sale.unitId, saleItemId: sale.items[0]!.id })).detail!;
  const p = original.statement;
  const restricted = C.PatientPackageSchema.parse({
    ...p,
    paid: null,
    total: null,
    toReceive: null,
    payer: null,
    nextReturn: null,
    sold: { ...p.sold, userId: null, name: "" },
    doses: [
      { ...p.doses[0], status: "reserved", scheduledRestricted: true },
      { ...p.doses[1], status: "applied", applicationRestricted: true },
      p.doses[2],
    ],
  });
  const progress = journeyOf(restricted.doses);
  expect(progress.applied).toHaveLength(1);
  expect(progress.scheduled).toHaveLength(1);
  expect(progress.next).toBeUndefined();
  expect(progress.available).toBe(2);
  const session = admin();
  const other = session.units.find((u) => u.id !== sale.unitId)!;
  render(
    <SessionProvider session={{ ...session, activeUnitId: other.id }}>
      <PackageStatementContent personId={original.personId} items={[restricted]} />
    </SessionProvider>,
  );
  expect(screen.queryByText(/R\$/)).toBeNull();
  expect(screen.getByText("Valores restritos à equipe da unidade de venda.")).toBeVisible();
  expect(screen.getByText("Aplicada · detalhes restritos")).toBeVisible();
  expect(screen.getByText(/Próximo retorno/)).toHaveTextContent("Horário de acesso restrito");
  expect(screen.getAllByRole("link", { name: "Agendar dose" })).toHaveLength(1);
  expect(screen.getByRole("link", { name: "Agendar dose" })).toHaveAttribute(
    "href",
    "/agendamentos/novo?entitlementId=" + p.doses[2]!.entitlementId,
  );
  expect(screen.queryByRole("link", { name: /Ver venda/ })).toBeNull();
});

it("RNDS na ficha usa a aplicação de origem e reprocessa apenas o envio com falha", async () => {
  const { sale, doses } = await packageSale();
  const db = applicationsStore;
  const api = createApplicationsData(admin());
  db.entitlements = structuredClone(doses);
  db.patients[0]!.personId = payer().id;
  db.vaccines[0]!.id = doses[0]!.vaccineId;
  const lot = db.lots[0]!;
  const before = lot.availableDoses;
  const a = await api.apply({
    unitId: sale.unitId,
    entitlementId: doses[0]!.id,
    lotId: lot.lotId,
    dose: "D1",
    route: "intramuscular",
    site: "left_deltoid",
    screeningVersion: 1,
    screening: db.screening.questions.map((q) => ({ questionId: q.id, answer: "no" })),
  });
  processOfficialRecords(db, "error");
  const store = getCommerceStore(admin());
  const snapshot = JSON.stringify([store.sales, store.movements]);
  mount();
  await userEvent.click(await screen.findByRole("button", { name: /Abrir ficha/ }));
  const dialog = within(await screen.findByRole("dialog"));
  await dialog.findByText(/1 de 3 doses aplicadas/);
  expect(db.historyReads).toHaveLength(0);
  await userEvent.click(dialog.getByRole("button", { name: "Ver envios por dose" }));
  await dialog.findByText(/Falha simulada no envio/);
  expect(db.historyReads).toEqual([payer().id]);
  await userEvent.click(dialog.getByRole("button", { name: "Reprocessar" }));
  await userEvent.click(await screen.findByRole("button", { name: "Confirmar reprocessamento" }));
  await waitFor(() => expect(db.applications[0]!.officialRecord?.status).toBe("pending"));
  processOfficialRecords(db, "confirmed");
  processOfficialRecords(db, "confirmed");
  expect(db.applications).toHaveLength(1);
  expect(db.applications[0]).toMatchObject({
    id: a.id,
    officialRecord: { attempts: 2, status: "confirmed", environment: "simulated" },
  });
  expect(lot.availableDoses).toBe(before - 1);
  expect(db.entitlements.filter((e) => e.status === "applied")).toHaveLength(1);
  expect(JSON.stringify([store.sales, store.movements])).toBe(snapshot);
  await expect(api.retryOfficialRecord(a.id)).rejects.toMatchObject({
    code: "application.official_record_not_retryable",
  });
});
