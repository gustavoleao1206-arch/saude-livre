import { selectRecordAction } from "../components/record-action-test-utils";
import { beforeAll, beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { generatedCpf } from "@/mocks/patients/store";
import { getMockSession } from "@/mocks/session";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import {
  makeAppointmentsStore,
  createAppointmentsMock,
  processAppointmentsQueue,
  appointmentMockId,
  type AppointmentsStore,
} from "@/mocks/appointments/data";
import { AgendaPage } from "@/features/appointments/list";
import { NewAppointmentPage } from "@/features/appointments/new";
import { AppointmentDetailPage } from "@/features/appointments/detail";
import { ActionPanel } from "@/features/appointments/agenda/action-panel";
import { ApplyLinks } from "@/features/appointments/apply-links";
import { AppointmentSeries } from "@/features/appointments/series";
import { AppointmentFollowUpPage } from "@/features/appointments/follow-up";
import { AppointmentSchedulePage } from "@/features/appointments/schedule";
import { installBrowserMocks } from "../browser-mocks";
const state = vi.hoisted(() => ({
  db: undefined as AppointmentsStore | undefined,
  query: "",
  patientCreate: vi.fn<(input: C.PatientCreateRequest) => Promise<C.Patient>>(),
  patientGet: vi.fn<(id: string) => Promise<C.Patient>>(),
  duplicateCheck: vi.fn<(input: C.PatientDuplicateCheckRequest) => Promise<C.PatientDuplicateCheckResult>>(),
  cpfLookup: vi.fn<(input: C.PatientCpfLookupRequest) => Promise<C.PatientCpfLookupResult>>(),
  list: vi.fn(),
  create: vi.fn(),
  fitIn: vi.fn(),
  cancel: vi.fn(),
  record: vi.fn(),
  getVaccine: vi.fn(),
  vaccineOptions: vi.fn<(q: C.AppointmentVaccineOptionsQuery) => Promise<C.AppointmentVaccineOptions>>(),
  nextDoses: vi.fn<(q: C.AppointmentNextDosesQuery) => Promise<C.AppointmentNextDoses>>(),
  attendance: vi.fn<(q: C.AppointmentAttendanceQuery) => Promise<C.AppointmentPatientAttendance>>(),
  seriesPlan: vi.fn<(id: string) => Promise<C.AppointmentSeriesPlan>>(),
  createSeries: vi.fn<(id: string, input: C.AppointmentSeriesCreateRequest) => Promise<C.AppointmentSeriesCreated>>(),
  sale: vi.fn(),
  entitlements: vi.fn(),
  push: vi.fn(),
  error: undefined as unknown,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(state.query),
  useRouter: () => ({ push: state.push, refresh: vi.fn() }),
}));
vi.mock("@/features/appointments/data", async () => {
  const { createAppointmentsMock } = await import("@/mocks/appointments/data");
  return {
    createAppointmentsData: (session: C.SessionContext) => {
      const api = createAppointmentsMock(session, state.db);
      return {
        ...api,
        vaccineOptions: (q: C.AppointmentVaccineOptionsQuery) => state.vaccineOptions(q) ?? api.vaccineOptions(q),
        nextDoses: (q: C.AppointmentNextDosesQuery) => state.nextDoses(q) ?? api.nextDoses(q),
        attendance: (q: C.AppointmentAttendanceQuery) => state.attendance(q) ?? api.attendance(q),
        seriesPlan: (id: string) => state.seriesPlan(id) ?? api.seriesPlan(id),
        createSeries: (id: string, input: C.AppointmentSeriesCreateRequest) =>
          state.createSeries(id, input) ?? api.createSeries(id, input),
        list: (q: C.AppointmentListQuery) => {
          state.list(q);
          return api.list(q);
        },
        cancel: (id: string, v: C.AppointmentCancelRequest) => {
          state.cancel(id, v);
          return api.cancel(id, v);
        },
        fitIn: (v: C.AppointmentFitInRequest) => {
          state.fitIn(v);
          if (state.error) return Promise.reject(state.error);
          return api.fitIn(v);
        },
        create: (v: C.AppointmentCreateRequest) => {
          state.create(v);
          if (state.error) return Promise.reject(state.error);
          return api.create(v);
        },
        reschedule: (id: string, v: C.AppointmentRescheduleRequest) =>
          state.error ? Promise.reject(state.error) : api.reschedule(id, v),
        checkIn: (id: string, v: C.AppointmentVersionRequest) => {
          if (state.error) return Promise.reject(state.error);
          return api.checkIn(id, v);
        },
        noShow: (id: string, v: C.AppointmentVersionRequest) => {
          if (state.error) return Promise.reject(state.error);
          return api.noShow(id, v);
        },
      };
    },
  };
});
vi.mock("@/features/patients/data", () => ({
  createPatientsData: () => ({
    create: async (input: C.PatientCreateRequest) => {
      const override = state.patientCreate(input);
      if (override) return override;
      const id = appointmentMockId(++state.db!.sequence);
      const name = input.socialName || input.fullName;
      const patient = C.PatientSchema.parse({
        ...input,
        id,
        displayName: name,
        birthDate: input.birthDate ?? null,
        age: 34,
        isMinor: false,
        cpfHint: null,
        registeredUnitName: "Unidade exemplo",
        status: "active",
        hasPendingIssues: false,
        socialName: input.socialName ?? null,
        motherName: input.motherName ?? null,
        cnsHint: null,
        foreignDocument: null,
        email: input.email ?? null,
        address: input.address
          ? Object.fromEntries(
              ["postalCode", "street", "number", "complement", "district", "city", "uf"].map((key) => [
                key,
                input.address?.[key as keyof C.AddressInput] ?? null,
              ]),
            )
          : null,
        notes: input.notes ?? null,
        inactivation: null,
        guardians: [],
        dependents: [],
        endedGuardians: [],
        pendingIssues: [],
        motherSuggestion: null,
        version: 1,
        createdAt: new Date().toISOString(),
        createdBy: null,
        updatedAt: new Date().toISOString(),
        updatedBy: null,
      });
      state.db!.patients.push({
        id,
        name,
        age: patient.age!,
        birthDate: patient.birthDate,
        isMinor: patient.isMinor,
        active: true,
        nextDoses: [],
        due: {},
        contact: { personId: id, name, relation: "self", phones: patient.phones, whatsappOptedOut: false },
      });
      return patient;
    },
    duplicateCheck: (input: C.PatientDuplicateCheckRequest) =>
      state.duplicateCheck(input) ?? Promise.resolve({ exact: null, possible: [] }),
    cpfLookup: (input: C.PatientCpfLookupRequest) =>
      state.cpfLookup(input) ?? Promise.resolve({ matched: false, source: "simulated" }),
    search: async ({ query = "", includeInactive }: C.PatientSearchRequest) => ({
      items: state
        .db!.patients.filter(
          (p) =>
            p.name.toLocaleLowerCase("pt-BR").includes(query.trim().toLocaleLowerCase("pt-BR")) &&
            (includeInactive || p.active),
        )
        .map((p) =>
          C.PatientListItemSchema.parse({
            id: p.id,
            displayName: p.name,
            birthDate: null,
            age: p.age,
            isMinor: p.isMinor,
            isPatient: true,
            cpfHint: null,
            registeredUnitName: "Unidade exemplo",
            status: p.active ? "active" : "inactive",
            hasPendingIssues: false,
          }),
        ),
      truncated: false,
    }),
    get: async (id: string) =>
      state.patientGet(id) ?? {
        id,
        status: state.db!.patients.find((p) => p.id === id)?.active ? "active" : "inactive",
        displayName: state.db!.patients.find((p) => p.id === id)?.name,
        isMinor: false,

        guardians: [
          {
            id: appointmentMockId(40),
            guardian: { id: appointmentMockId(41), displayName: "Responsável Exemplo", status: "active" },
            legalEffective: true,
            isFinancial: true,
            endedAt: null,
          },
        ],
      },
  }),
}));
vi.mock("@/features/sales/data", () => ({
  createSalesData: () => ({
    entitlements: async (q: C.DoseEntitlementListQuery) => {
      state.entitlements(q);
      return {
        items: state.db!.entitlements.filter((e) => !q.status || e.status === q.status),
        nextCursor: null,
      };
    },
    create: async (v: C.SaleCreateRequest) => {
      state.sale(v);
      return { id: appointmentMockId(50) };
    },
  }),
}));
vi.mock("@/features/applications/data", () => ({
  createApplicationsData: () => ({ record: state.record }),
}));
vi.mock("@/features/catalog/data", () => ({
  createCatalogData: () => ({ getVaccine: state.getVaccine }),
}));
const session = getMockSession("admin");
let db: AppointmentsStore;
const mount = (node: ReactNode, s = session) => render(<SessionProvider session={s}>{node}</SessionProvider>);
const api = () => createAppointmentsMock(session, db);
async function seed(time = "11:00", date = "2026-11-24", toSell = false) {
  return api().create({
    unitId: session.activeUnitId!,
    patientId: db.patients[0]!.id,
    startsAt: C.instantOf(date, time, "America/Maceio").toISOString(),
    items: [toSell ? { vaccineId: db.vaccines[0]!.id } : { entitlementId: db.entitlements[0]!.id }],
  });
}
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-24T13:00:00Z"));
  db = makeAppointmentsStore(session);
  state.db = db;
  state.error = undefined;
  state.patientCreate.mockReset();
  state.patientGet.mockReset();
  state.duplicateCheck.mockReset();
  state.cpfLookup.mockReset();
  state.query = "";
  localStorage.clear();
  state.vaccineOptions.mockReset();
  state.nextDoses.mockReset();
  state.attendance.mockReset();
  state.seriesPlan.mockReset();
  state.createSeries.mockReset();
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

describe("Aplicar doses no detalhe e no painel da agenda", () => {
  function applicatorSession(): C.SessionContext {
    const s = getMockSession("aplicador");
    // O mock compartilhado ainda não inclui applications.write no Aplicador.
    return { ...s, permissions: [...s.permissions, "applications.write"] };
  }

  it.each(["arrived", "in_service", "completed"] as const)("detalhe com situação %s", async (status) => {
    let a = await seed();
    a = await api().checkIn(a.id, { version: a.version });
    if (status !== "arrived") a = await api().startService(a.id, { version: a.version });
    if (status === "completed") a = await api().complete(a.id, { version: a.version });
    mount(<AppointmentDetailPage id={a.id} />, applicatorSession());
    await screen.findByRole("heading", { name: "Mensagens" });
    const link = screen.queryByRole("link", { name: `Aplicar · ${a.items[0]!.vaccine.name}` });
    if (status === "completed") expect(link).not.toBeInTheDocument();
    else {
      expect(link).toBeVisible();
      expect(link).toHaveAttribute(
        "href",
        `/aplicacoes?entitlementId=${encodeURIComponent(a.items[0]!.entitlementId!)}`,
      );
    }
  });

  it.each([
    { profile: "aplicador", status: "arrived", otherUnit: false, visible: true },
    { profile: "aplicador", status: "in_service", otherUnit: false, visible: true },
    { profile: "recepcao", status: "arrived", otherUnit: false, visible: false },
    { profile: "recepcao", status: "in_service", otherUnit: false, visible: false },
    { profile: "aplicador", status: "arrived", otherUnit: true, visible: false },
    { profile: "aplicador", status: "in_service", otherUnit: true, visible: false },
  ] as const)(
    "painel: $profile, $status, outra unidade=$otherUnit",
    async ({ profile, status, otherUnit, visible }) => {
      let a = await seed();
      const agenda = await api().agenda({ unitId: a.unitId, from: a.date, to: a.date });
      const entry = agenda.entries.find((e) => e.id === a.id)!;
      a = await api().checkIn(a.id, { version: a.version });
      if (status === "in_service") a = await api().startService(a.id, { version: a.version });
      // O cartão ainda está agendado; os links devem usar o detalhe atualizado.
      mount(
        <ActionPanel
          entry={otherUnit ? { ...entry, unitId: appointmentMockId(999) } : entry}
          timezone="America/Maceio"
          onClose={vi.fn()}
          reload={vi.fn()}
        />,
        profile === "aplicador" ? applicatorSession() : getMockSession(profile),
      );
      if (otherUnit) await screen.findByText("Para alterar, troque a unidade ativa.");
      else await screen.findByText(C.APPOINTMENT_QUEUE_STATUS_LABELS[status] ?? C.APPOINTMENT_STATUS_LABELS[status]);
      const link = screen.queryByRole("link", { name: `Aplicar · ${a.items[0]!.vaccine.name}` });
      if (visible) {
        expect(link).toBeVisible();
        expect(link).toHaveAttribute(
          "href",
          `/aplicacoes?entitlementId=${encodeURIComponent(a.items[0]!.entitlementId!)}`,
        );
      } else expect(link).not.toBeInTheDocument();
    },
  );

  it("mostra apenas doses abertas com direito e codifica o identificador", async () => {
    const a = await seed();
    const item = a.items[0]!;
    mount(
      <ApplyLinks
        appointment={{
          ...a,
          status: "in_service",
          items: [
            { ...item, entitlementId: "dose/teste?&" },
            { ...item, id: appointmentMockId(901), status: "applied" },
            { ...item, id: appointmentMockId(902), status: "released" },
            { ...item, id: appointmentMockId(903), entitlementId: null },
            { ...item, id: appointmentMockId(904), entitlementId: appointmentMockId(905) },
          ],
        }}
      />,
      applicatorSession(),
    );
    const links = screen.getAllByRole("link", { name: `Aplicar · ${item.vaccine.name}` });
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute("href", "/aplicacoes?entitlementId=dose%2Fteste%3F%26");
    expect(links[1]).toHaveAttribute("href", `/aplicacoes?entitlementId=${appointmentMockId(905)}`);
  });
});

async function choosePatient(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText("Buscar pessoa por nome"), "Ana");
  await user.click(await screen.findByRole("button", { name: "Ana Exemplo · 30 anos" }));
}
describe("Telas da agenda", () => {
  it("mostra a trilha Início › Agenda sem repetir o item Agenda", async () => {
    mount(<AgendaPage />);
    await waitFor(() => expect(screen.queryByText("Carregando…")).not.toBeInTheDocument());
    const breadcrumb = within(screen.getByRole("navigation", { name: "Caminho de navegação" }));
    expect(breadcrumb.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Início", "Agenda"]);
    expect(breadcrumb.getByRole("link", { name: "Início" })).toHaveAttribute("href", "/dashboard");
    expect(breadcrumb.getAllByText("Agenda")).toHaveLength(1);
    expect(breadcrumb.getByRole("link", { name: "Agenda" })).toHaveAttribute("aria-current", "page");
  });
  it("mostra chegada em texto e esconde ações sem permissão", async () => {
    const a = await seed();
    await api().checkIn(a.id, { version: 1 });
    mount(<AgendaPage />, { ...session, permissions: ["appointments.read"], networkPermissions: [] });
    expect(await screen.findByRole("button", { name: "Ana Exemplo · 11:00 · Aguardando atendimento" })).toBeVisible();
    expect(screen.queryByRole("link", { name: /Novo agendamento/ })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Semana" })).toHaveAttribute("aria-selected", "true");
  });
  it("sem grade própria usa o padrão da rede", async () => {
    db.schedules = [];
    mount(<AgendaPage />);
    expect(await screen.findByText(/Horário padrão da rede/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Configurações da agenda" })).toHaveAttribute(
      "href",
      "/agendamentos/grade",
    );
    expect(screen.queryByText(/ainda não tem grade/)).not.toBeInTheDocument();
  });
  it("agenda dose comprada, usa startsAt da disponibilidade, mostra sugestão e reserva", async () => {
    const user = userEvent.setup();
    mount(<NewAppointmentPage />);
    await choosePatient(user);
    await user.click(await screen.findByRole("button", { name: /Adicionar Vacina.*Dose 1/ }));
    expect(
      within(screen.getByRole("button", { name: "Remover dose 1" }).closest("li")!).getByText(
        "Pelo cartão: a partir de 26/11/2026",
      ),
    ).toBeVisible();
    await user.click(await screen.findByRole("button", { name: "11:00 · 3 de 3 livres" }));
    await user.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    expect(await screen.findByRole("heading", { name: "Agendamento criado" })).toBeVisible();
    expect(state.create).toHaveBeenCalledWith(
      expect.objectContaining({
        startsAt: "2026-11-24T14:00:00.000Z",
        items: [{ entitlementId: db.entitlements[0]!.id }],
      }),
    );
    expect(screen.getByText(/Dose reservada no lote L-DEMO-01/)).toBeVisible();
    expect(state.record).not.toHaveBeenCalled();
    expect(state.getVaccine).not.toHaveBeenCalled();
  });
  it("Recepção vê sugestão e fechamento, não escolhe lotado e recebe próximo horário no slot_full", async () => {
    db.schedules[0]!.capacityPerSlot = 1;
    await seed();
    db.patients[0]!.due[db.vaccines[0]!.id] = "2026-11-26";
    await api().createException(session.activeUnitId!, {
      date: "2026-11-25",
      kind: "closed",
      reason: "Feriado exemplo",
    });
    const user = userEvent.setup();
    mount(<NewAppointmentPage />, getMockSession("recepcao"));
    await choosePatient(user);
    await user.click(
      await screen.findByRole("button", { name: /Adicionar Vacina de demonstração · R\$ 120,00 · A vender/ }),
    );
    expect(
      within(screen.getByRole("button", { name: "Remover dose 1" }).closest("li")!).getByText(
        "Pelo cartão: a partir de 26/11/2026",
      ),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText("Dia"), { target: { value: "2026-11-25" } });
    expect(await screen.findByText(/A unidade está fechada nesta data: Feriado exemplo/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Dia"), { target: { value: "2026-11-24" } });
    const slot = await screen.findByRole("button", { name: "11:00 · 0 de 1 livres · Lotado" });
    expect(slot).toBeDisabled();
    expect(screen.queryByRole("checkbox", { name: "Encaixe" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "11:30 · 1 de 1 livres" }));
    state.error = new ProblemError(problemFromCode("appointment.slot_full"));
    await user.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    expect(await screen.findByText("Este horário acabou de ser ocupado")).toBeVisible();
    expect((await screen.findAllByRole("link", { name: /Agendar neste horário/ })).length).toBeGreaterThan(0);
    expect(state.create).toHaveBeenCalledWith(expect.objectContaining({ items: [{ vaccineId: db.vaccines[0]!.id }] }));
    expect(state.create.mock.calls[0]![0]).not.toHaveProperty("overbookReason");
  });
  it("Recepção vê sugestões due/upcoming nas doses e todas as linhas sem permissões clínicas ou de estoque", async () => {
    const reception = getMockSession("recepcao");
    expect(reception.permissions).toContain("appointments.manage");
    expect(reception.permissions).not.toContain("applications.read");
    expect(reception.permissions).not.toContain("stock.read");
    const user = userEvent.setup();
    mount(<NewAppointmentPage />, reception);
    expect(state.nextDoses).not.toHaveBeenCalled();
    await choosePatient(user);
    await user.click(await screen.findByRole("button", { name: /Adicionar Vacina.*Dose 1/ }));
    expect(
      within(screen.getByRole("button", { name: "Remover dose 1" }).closest("li")!).getByText(
        "Pelo cartão: a partir de 26/11/2026",
      ),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: /Adicionar Vacina anual.*A vender/ }));
    expect(
      within(screen.getByRole("button", { name: "Remover dose 2" }).closest("li")!).getByText(
        "Pelo cartão: já pode tomar",
      ),
    ).toBeVisible();
    const summary = screen.getByText("Próximas doses pelo cartão de vacinas");
    const details = summary.closest("details")!;
    expect(details).not.toHaveAttribute("open");
    await user.click(summary);
    expect(details).toHaveAttribute("open");
    const rows = within(details).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent(
      `${C.VACCINE_CARD_GROUP_LABELS.hepatitis_b} · ${C.APPLICATION_DOSE_LABELS.D1}: a partir de 26/11/2026`,
    );
    expect(rows[1]).toHaveTextContent(
      `${C.VACCINE_CARD_GROUP_LABELS.influenza} · ${C.APPLICATION_DOSE_LABELS.DA}: já pode tomar`,
    );
    expect(state.nextDoses).toHaveBeenCalledExactlyOnceWith({
      unitId: reception.activeUnitId,
      patientId: db.patients[0]!.id,
    });
    expect(state.record).not.toHaveBeenCalled();
    expect(state.getVaccine).not.toHaveBeenCalled();
  });
  it.each(["no_birth_date", "empty"] as const)("mostra o estado %s sem sugestão na dose", async (kind) => {
    if (kind === "no_birth_date") db.patients[0]!.birthDate = null;
    else db.patients[0]!.nextDoses = [];
    const user = userEvent.setup();
    mount(<NewAppointmentPage />, getMockSession("recepcao"));
    await choosePatient(user);
    await user.click(await screen.findByRole("button", { name: /Adicionar Vacina.*Dose 1/ }));
    await user.click(await screen.findByText("Próximas doses pelo cartão de vacinas"));
    expect(
      screen.getByText(
        kind === "no_birth_date"
          ? "Sem data de nascimento para calcular sugestões."
          : "Nenhuma dose prevista pelo calendário.",
      ),
    ).toBeVisible();
    expect(screen.queryByText(/Pelo cartão:/)).not.toBeInTheDocument();
  });
  it("não associa sugestão a uma vacina ausente de vaccineIds", async () => {
    db.vaccines[0]!.active = false;
    const user = userEvent.setup();
    mount(<NewAppointmentPage />);
    await choosePatient(user);
    await user.click(await screen.findByRole("button", { name: /Adicionar Vacina.*Dose 1/ }));
    await user.click(await screen.findByText("Próximas doses pelo cartão de vacinas"));
    expect(screen.getByText(/Hepatite B.*a partir de 26/)).toBeVisible();
    expect(
      within(screen.getByRole("button", { name: "Remover dose 1" }).closest("li")!).queryByText(/Pelo cartão:/),
    ).not.toBeInTheDocument();
  });
  it("carrega sugestões sem bloquear a criação do agendamento", async () => {
    state.nextDoses.mockReturnValueOnce(new Promise(() => {}));
    const user = userEvent.setup();
    mount(<NewAppointmentPage />);
    await choosePatient(user);
    await user.click(await screen.findByRole("button", { name: /Adicionar Vacina.*Dose 1/ }));
    await user.click(await screen.findByRole("button", { name: "11:00 · 3 de 3 livres" }));
    expect(screen.getByText("Carregando…")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    expect(await screen.findByRole("heading", { name: "Agendamento criado" })).toBeVisible();
  });
  it("permite recarregar as sugestões após erro", async () => {
    state.nextDoses.mockRejectedValueOnce(new Error("Falha sintética"));
    const user = userEvent.setup();
    mount(<NewAppointmentPage />);
    await choosePatient(user);
    expect(await screen.findByText("Não foi possível carregar os dados.")).toBeVisible();
    await user.click(await screen.findByRole("button", { name: /Adicionar Vacina.*Dose 1/ }));
    await user.click(await screen.findByRole("button", { name: "11:00 · 3 de 3 livres" }));
    expect(screen.getByRole("button", { name: "Confirmar agendamento" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Recarregar" }));
    expect(await screen.findByText("Próximas doses pelo cartão de vacinas")).toBeVisible();
    expect(state.nextDoses).toHaveBeenCalledTimes(2);
    expect(state.create).not.toHaveBeenCalled();
  });
  it("descarta as sugestões anteriores ao trocar a pessoa", async () => {
    const other = structuredClone(db.patients[0]!);
    other.id = appointmentMockId(80);
    other.name = "Bia Exemplo";
    other.nextDoses = [];
    db.patients.push(other);
    const user = userEvent.setup();
    mount(<NewAppointmentPage />);
    await choosePatient(user);
    await user.click(await screen.findByRole("button", { name: /Adicionar Vacina.*Dose 1/ }));
    expect(
      within(screen.getByRole("button", { name: "Remover dose 1" }).closest("li")!).getByText(
        "Pelo cartão: a partir de 26/11/2026",
      ),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Trocar pessoa" }));
    await user.type(screen.getByLabelText("Buscar pessoa por nome"), "Bia");
    await user.click(await screen.findByRole("button", { name: "Bia Exemplo · 30 anos" }));
    await user.click(await screen.findByText("Próximas doses pelo cartão de vacinas"));
    expect(screen.getByText("Nenhuma dose prevista pelo calendário.")).toBeVisible();
    expect(screen.queryByText(/Pelo cartão:/)).not.toBeInTheDocument();
    expect(state.nextDoses).toHaveBeenLastCalledWith({ unitId: session.activeUnitId, patientId: other.id });
  });
  it("remarca mostrando o novo horário e cancela com motivo", async () => {
    const a = await seed(),
      user = userEvent.setup();
    mount(<AppointmentDetailPage id={a.id} />);
    await user.click(await screen.findByRole("button", { name: "Alterar" }));
    await user.click(await screen.findByRole("button", { name: "12:00 · 3 de 3 livres" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar" }));
    expect(await screen.findByText(/Novo horário: 24\/11\/2026 às 12:00/)).toBeVisible();
    expect(db.appointments[0]!.status).toBe("rescheduled");
    expect(db.appointments[1]!.time).toBe("12:00");
  });
  it("cancelamento exige motivo da lista e libera a dose", async () => {
    const a = await seed(),
      user = userEvent.setup();
    mount(<AppointmentDetailPage id={a.id} />);
    await user.click(await screen.findByRole("button", { name: "Excluir" }));
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar exclusão" })).toBeDisabled();
    await user.click(screen.getByRole("radio", { name: C.APPOINTMENT_CANCEL_REASON_LABELS.unit_request }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar exclusão" }));
    expect(await screen.findByText("Cancelado")).toBeVisible();
    expect(db.appointments[0]!.cancelled?.reason).toBe("unit_request");
    expect(state.cancel).toHaveBeenCalledWith(a.id, { version: a.version, reason: "unit_request" });
    expect(db.entitlements[0]!.status).toBe("pending");
  });
  it("chegada e falta mostram o detalhe do erro de transição da API", async () => {
    const { ProblemError, problemFromCode } = await import("@/lib/api/problem");
    const a = await seed();
    vi.setSystemTime(new Date("2026-11-24T15:00:00Z"));
    const user = userEvent.setup();
    mount(<AppointmentDetailPage id={a.id} />);
    state.error = new ProblemError(
      problemFromCode("appointment.invalid_transition", { detail: "A chegada é registrada no dia do horário." }),
    );
    await user.click(await screen.findByRole("button", { name: "Registrar chegada" }));
    expect(await screen.findByText("A chegada é registrada no dia do horário.")).toBeVisible();
    state.error = new ProblemError(
      problemFromCode("appointment.invalid_transition", {
        detail: "A falta só pode ser registrada depois do horário.",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Registrar falta" }));
    expect(await screen.findByText("A falta só pode ser registrada depois do horário.")).toBeVisible();
    state.error = undefined;
    await user.click(screen.getByRole("button", { name: "Registrar falta" }));
    expect(await screen.findByText("Faltou")).toBeVisible();
  });
  it("mensagens simuladas e contatos no detalhe; venda na chegada com responsável", async () => {
    db.patients[0]!.isMinor = true;
    const a = await seed("11:00", "2026-11-25", true);
    processAppointmentsQueue(db);
    await api().registerContact(a.id, { channel: "phone_call", outcome: "confirmed" });
    vi.setSystemTime(new Date("2026-11-25T13:00:00Z"));
    await api().checkIn(a.id, { version: 2 });
    const user = userEvent.setup();
    mount(<AppointmentDetailPage id={a.id} />);
    expect(await screen.findByText("Simulação — nada foi enviado")).toBeVisible();
    expect(screen.getByText(/Quem atendeu: Ana Exemplo/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Vender as doses" }));
    await user.selectOptions(await screen.findByLabelText("Pagador"), appointmentMockId(41));
    await user.click(screen.getByRole("button", { name: "Criar venda" }));
    await waitFor(() => expect(state.push).toHaveBeenCalledWith(`/vendas/${appointmentMockId(50)}`));
    expect(state.sale).toHaveBeenCalledWith(
      expect.objectContaining({
        payerPersonId: appointmentMockId(41),
        items: [
          {
            itemKind: "vaccine",
            itemId: db.vaccines[0]!.id,
            quantity: 1,
            beneficiaryPersonId: db.patients[0]!.id,
            intent: "immediate",
          },
        ],
      }),
    );
  });
  it("pendências filtram motivos e contato sem texto livre registra oposição", async () => {
    await seed("11:00", "2026-11-25");
    processAppointmentsQueue(db);
    const user = userEvent.setup();
    mount(<AppointmentFollowUpPage />);
    expect(await screen.findByText("Envio simulado: nenhuma mensagem sai de verdade")).toBeVisible();
    await user.selectOptions(screen.getByLabelText("Motivo da pendência"), "no_stock");
    expect(screen.getByText("Nenhuma pendência com este motivo.")).toBeVisible();
    await user.selectOptions(screen.getByLabelText("Motivo da pendência"), "no_reply");
    await user.click(screen.getByRole("button", { name: /^Registrar contato ·/ }));
    expect(within(screen.getByRole("dialog")).queryByRole("textbox")).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Resultado"), "opted_out");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(db.patients[0]!.contact!.whatsappOptedOut).toBe(true));
    expect(await screen.findByText("Não quer mais mensagens", { selector: "span" })).toBeVisible();
  });
  it("grade recusa períodos inválidos, mostra prévia e avisa sobre exceção", async () => {
    await seed();
    const user = userEvent.setup();
    mount(<AppointmentSchedulePage />);
    await user.click(await screen.findByRole("button", { name: "Editar horário próprio" }));
    const end = await screen.findByLabelText("Fim · Segunda-feira · Período 1");
    fireEvent.change(end, { target: { value: "07:00" } });
    await user.click(screen.getByRole("button", { name: "Salvar grade" }));
    expect(await screen.findByText("O fim precisa vir depois do começo, com ao menos um horário")).toBeVisible();
    fireEvent.change(end, { target: { value: "09:00" } });
    await user.click(screen.getByRole("button", { name: "Salvar grade" }));
    expect(await screen.findByText("Grade salva.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Editar horário próprio" }));
    expect(screen.getByText("08:00 · 08:30")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Nova exceção" }));
    await user.type(screen.getByLabelText("Motivo"), "Feriado exemplo");
    await user.click(screen.getByRole("button", { name: "Criar exceção" }));
    expect(
      await screen.findByText("1 agendamentos ativos ficaram fora do horário: eles estão nas pendências"),
    ).toBeVisible();
    await selectRecordAction("Excluir", "Ações: Exceção de 24/11/2026");
    await user.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
    expect(await screen.findByText("Exceção removida.")).toBeVisible();
  });

  it("Recepção registra chegada e grade recarrega depois de conflito de versão", async () => {
    const a = await seed();
    const user = userEvent.setup();
    const reception = getMockSession("recepcao");
    const view = mount(<AppointmentDetailPage id={a.id} />, reception);
    await user.click(await screen.findByRole("button", { name: "Registrar chegada" }));
    expect(await screen.findByText("Chegou")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Alterar" })).not.toBeInTheDocument();
    view.unmount();
    mount(<AppointmentSchedulePage />);
    await user.click(await screen.findByRole("button", { name: "Editar horário próprio" }));
    await screen.findByRole("button", { name: "Salvar grade" });
    db.schedules[0]!.version++;
    db.schedules[0]!.capacityPerSlot = 7;
    await user.click(screen.getByRole("button", { name: "Salvar grade" }));
    expect(await screen.findByText(/A grade foi recarregada/)).toBeVisible();
    await waitFor(() => expect(screen.getByLabelText("Vagas por horário")).toHaveValue(7));
  });
  it("nega a grade sem appointments.settings", () => {
    mount(<AppointmentSchedulePage />, {
      ...session,
      permissions: ["appointments.read", "appointments.manage"],
      networkPermissions: [],
    });
    expect(screen.getByText(/Você não tem acesso a esta área/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Salvar grade" })).not.toBeInTheDocument();
  });
});

it("recebe a dose de pacote pelo link ao criar agendamento", async () => {
  db.entitlements[0]!.package = {
    packageId: appointmentMockId(600),
    packageName: "Pacote da infância",
    position: 1,
    vaccineDoses: 2,
    listPrice: "100.00",
    allocatedAmount: "80.00",
    dueAt: new Date().toISOString(),
    usableUntil: null,
    expired: false,
  };
  const dose = db.entitlements[0]!;
  state.query = `patientId=${db.patients[0]!.id}&entitlementId=${dose.id}`;
  const view = mount(<NewAppointmentPage />);
  await screen.findByText("Escolha até 10 doses (1/10).");
  expect(screen.getByText("Coberto pelo pacote · Pacote da infância")).toBeVisible();
  expect(screen.getByRole("button", { name: /Adicionar Vacina de demonstração · Dose/ })).toBeDisabled();
  view.unmount();
});
it("dose vencida não pode ser escolhida ao agendar", async () => {
  db.entitlements[0]!.package = {
    packageId: appointmentMockId(600),
    packageName: "Pacote vencido",
    position: 1,
    vaccineDoses: 2,
    listPrice: "100.00",
    allocatedAmount: "80.00",
    dueAt: new Date().toISOString(),
    usableUntil: "2026-10-01",
    expired: true,
  };
  mount(<NewAppointmentPage />);
  await choosePatient(userEvent.setup());
  expect(await screen.findByText(C.problemCodeInfo("package.expired").message)).toBeVisible();
  expect(screen.getByRole("button", { name: /Adicionar Vacina de demonstração · Dose/ })).toBeDisabled();
});

it("package.expired aparece junto da dose ao agendar e ao remarcar", async () => {
  const { ProblemError, problemFromCode } = await import("@/lib/api/problem");
  const view = mount(<NewAppointmentPage />);
  const user = userEvent.setup();
  await choosePatient(user);
  await user.click(await screen.findByRole("button", { name: /Adicionar Vacina.*Dose 1/ }));
  await user.click(await screen.findByRole("button", { name: "11:00 · 3 de 3 livres" }));
  state.error = new ProblemError(problemFromCode("package.expired"));
  await user.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
  await waitFor(() =>
    expect(screen.getAllByText(C.problemCodeInfo("package.expired").message).some((el) => el.closest("li"))).toBe(true),
  );
  view.unmount();
  state.error = undefined;
  const a = await seed();
  mount(<AppointmentDetailPage id={a.id} />);
  await user.click(await screen.findByRole("button", { name: "Alterar" }));
  const dialog = screen.getByRole("dialog");
  await user.click(await within(dialog).findByRole("button", { name: /12:00/ }));
  state.error = new ProblemError(problemFromCode("package.expired"));
  await user.click(within(dialog).getByRole("button", { name: "Confirmar" }));
  expect(
    await within(screen.getByRole("group", { name: "Doses do agendamento" })).findByText(
      C.problemCodeInfo("package.expired").message,
    ),
  ).toBeVisible();
});

const coverage = { packageId: appointmentMockId(600), packageName: "Pacote da infância" };
it.each([
  ["admin", true],
  ["admin", false],
  ["appointments.read", true],
  ["appointments.read", false],
] as const)("agenda e detalhe usam só o item: perfil %s, pacote %s", async (profile, covered) => {
  const appointment = await seed();
  db.appointments[0]!.items[0]!.package = covered ? coverage : null;
  const reader =
    profile === "admin" ? session : { ...session, permissions: ["appointments.read" as const], networkPermissions: [] };
  const view = mount(<AgendaPage />, reader);
  await screen.findByRole("button", { name: "Ana Exemplo · 11:00 · Agendado" });
  expect(state.entitlements).not.toHaveBeenCalled();
  view.unmount();
  mount(<AppointmentDetailPage id={appointment.id} />, reader);
  await screen.findByRole("link", { name: "11:00 · Ana Exemplo" });
  expect(screen.queryByText(`Coberto pelo pacote · ${coverage.packageName}`) !== null).toBe(covered);
  expect(state.entitlements).not.toHaveBeenCalled();
});
it("mantém o selo do item ao remarcar e registrar chegada sem consultar doses", async () => {
  const appointment = await seed();
  db.appointments[0]!.items[0]!.package = coverage;
  const user = userEvent.setup();
  mount(<AppointmentDetailPage id={appointment.id} />);
  await user.click(await screen.findByRole("button", { name: "Alterar" }));
  expect(within(screen.getByRole("dialog")).getByText(`Coberto pelo pacote · ${coverage.packageName}`)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Voltar" }));
  await user.click(screen.getByRole("button", { name: "Registrar chegada" }));
  expect(await screen.findByText("Chegou")).toBeVisible();
  expect(screen.getByText(`Coberto pelo pacote · ${coverage.packageName}`)).toBeVisible();
  expect(state.entitlements).not.toHaveBeenCalled();
});

// As faltas são criadas pelas transições públicas do mock, com o relógio no dia do horário.
async function missedAppointment(day: string, patientId = db.patients[0]!.id) {
  const previous = new Date();
  vi.setSystemTime(C.instantOf(day, "08:00", "America/Maceio"));
  if (!C.slotTimesOf(db.schedules[0]!, day, null).length) {
    await api().createException(session.activeUnitId!, {
      date: day,
      kind: "special_hours",
      start: "08:00",
      end: "18:00",
      reason: "Horário de teste",
    });
  }
  const appointment = await api().create({
    unitId: session.activeUnitId!,
    patientId,
    startsAt: C.instantOf(day, "11:00", "America/Maceio").toISOString(),
    items: [{ vaccineId: db.vaccines[0]!.id }],
  });
  vi.setSystemTime(C.instantOf(day, "12:00", "America/Maceio"));
  const missed = await api().noShow(appointment.id, { version: appointment.version });
  vi.setSystemTime(previous);
  return missed;
}
function otherPatient() {
  const patient = structuredClone(db.patients[0]!);
  patient.id = appointmentMockId(80);
  patient.name = "Bia Exemplo";
  if (patient.contact) {
    patient.contact.personId = patient.id;
    patient.contact.name = patient.name;
  }
  db.patients.push(patient);
  return patient;
}

describe("A5 · faltas à vista", () => {
  it.each([
    ["2026-11-23", "Faltou ontem, às 11:00"],
    ["2026-11-21", "Faltou em 21/11/2026, às 11:00"],
  ])("mostra a falta de %s e somente ações aceitas", async (day, label) => {
    const appointment = await missedAppointment(day!);
    // Já é dia 25 em UTC, mas ainda dia 24 na unidade.
    vi.setSystemTime(new Date("2026-11-25T01:00:00Z"));
    mount(<AppointmentFollowUpPage />);
    const link = await screen.findByRole("link", { name: `${label} · Ana Exemplo` });
    expect(link).toHaveAttribute("href", `/agendamentos/${appointment.id}`);
    const row = within(link.closest("li")!);
    expect(row.getByText("Faltou: remarcar")).toBeVisible();
    expect(row.getByRole("note")).toHaveTextContent("Faltou 1 vez nos últimos 12 meses");
    expect(row.getByRole("link", { name: /^Agendar de novo ·.*Ana Exemplo/ })).toHaveAttribute(
      "href",
      `/agendamentos/novo?fromAppointmentId=${appointment.id}`,
    );
    expect(row.getAllByRole("button")).toHaveLength(1);
    expect(row.getByRole("button", { name: /^Registrar contato ·.*Ana Exemplo/ })).toBeEnabled();
    expect(row.queryByText(/Somente agendamentos|Sem permissão/)).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Faltou: remarcar (1)" })).toBeInTheDocument();
  });
  it("não traz a falta de hoje e apresenta o vazio completo", async () => {
    await missedAppointment("2026-11-24");
    vi.setSystemTime(C.instantOf("2026-11-24", "13:00", "America/Maceio"));
    mount(<AppointmentFollowUpPage />);
    expect(
      await screen.findByText(
        "Nada a resolver: nenhuma falta dos últimos 7 dias e nenhum horário de hoje a 7 dias com pendência",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("link", { name: /Faltou/ })).not.toBeInTheDocument();
  });
  it("filtra só as faltas, mantém as contagens e mostra a nota também no horário futuro", async () => {
    await missedAppointment("2026-11-23");
    const other = otherPatient();
    await missedAppointment("2026-11-19", other.id);
    db.messaging = "disabled";
    await api().create({
      unitId: session.activeUnitId!,
      patientId: other.id,
      startsAt: "2026-11-24T14:00:00Z",
      items: [{ vaccineId: db.vaccines[0]!.id }],
    });
    const user = userEvent.setup();
    mount(<AppointmentFollowUpPage />);
    await screen.findByRole("option", { name: "Todos (2)" });
    expect(screen.getAllByRole("note")).toHaveLength(2);
    await user.selectOptions(screen.getByLabelText("Motivo da pendência"), "no_show");
    expect(screen.getByRole("link", { name: "Faltou ontem, às 11:00 · Ana Exemplo" })).toBeVisible();
    expect(screen.queryByRole("link", { name: /Bia Exemplo/ })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Todos (2)" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Faltou: remarcar (1)" })).toBeInTheDocument();
  });
  it.each([
    ["cancelled", "Não quer remarcar", true],
    ["no_answer", "Não atendeu", false],
  ] as const)("registra %s com as quatro opções próprias da falta", async (outcome, label, resolves) => {
    const appointment = await missedAppointment("2026-11-23");
    const user = userEvent.setup();
    mount(<AppointmentFollowUpPage />);
    await user.click(await screen.findByRole("button", { name: /^Registrar contato ·/ }));
    const select = screen.getByLabelText("Resultado");
    expect(
      within(select)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "Selecione o resultado",
      "Não atendeu",
      "Não quer remarcar",
      "Contato errado",
      "Não quer mais mensagens",
    ]);
    expect(screen.queryByRole("option", { name: "Confirmou" })).not.toBeInTheDocument();
    await user.selectOptions(select, outcome);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    if (resolves) {
      await screen.findByText(/^Nada a resolver:/);
      expect(screen.queryByRole("link", { name: /Faltou ontem/ })).not.toBeInTheDocument();
    } else {
      expect(await screen.findByText(new RegExp(`Último contato: ${label}`))).toBeVisible();
      expect(screen.getByRole("link", { name: /Faltou ontem/ })).toBeVisible();
    }
    expect((await api().get(appointment.id)).status).toBe("no_show");
  });
  it("oculta as ações de falta sem gestão e o contato quando não disponível", async () => {
    await missedAppointment("2026-11-23");
    const view = mount(<AppointmentFollowUpPage />, { ...session, permissions: ["appointments.read"] });
    const link = await screen.findByRole("link", { name: /Faltou ontem/ });
    expect(within(link.closest("li")!).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Agendar de novo/ })).not.toBeInTheDocument();
    view.unmount();
    db.patients[0]!.contact = null;
    mount(<AppointmentFollowUpPage />);
    expect(await screen.findByRole("link", { name: /Agendar de novo/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Registrar contato/ })).not.toBeInTheDocument();
  });
  it("no detalhe, cancelled significa Não quer remarcar e não oferece transições recusadas", async () => {
    const appointment = await missedAppointment("2026-11-23");
    await api().registerContact(appointment.id, { channel: "phone_call", outcome: "cancelled" });
    mount(<AppointmentDetailPage id={appointment.id} />);
    expect(await screen.findByText(/Ligação · Não quer remarcar/)).toBeVisible();
    expect(screen.getByRole("link", { name: /Agendar de novo/ })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /Alterar|Cancelar|Registrar chegada|Registrar falta/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Somente agendamentos marcados/)).not.toBeInTheDocument();
  });
  it("mostra a contagem no novo agendamento, permite agendar e a remove ao trocar a pessoa", async () => {
    await missedAppointment("2026-11-19");
    await missedAppointment("2026-11-23");
    const other = otherPatient();
    const user = userEvent.setup();
    mount(<NewAppointmentPage />);
    expect(state.attendance).not.toHaveBeenCalled();
    await choosePatient(user);
    expect(await screen.findByRole("note")).toHaveTextContent("Faltou 2 vezes nos últimos 12 meses");
    await user.click(await screen.findByRole("button", { name: /Adicionar Vacina.*Dose 1/ }));
    await user.click(await screen.findByRole("button", { name: "11:00 · 3 de 3 livres" }));
    expect(screen.getByRole("button", { name: "Confirmar agendamento" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Trocar pessoa" }));
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Buscar pessoa por nome"), "Bia");
    await user.click(await screen.findByRole("button", { name: "Bia Exemplo · 30 anos" }));
    await screen.findByText("Próximas doses pelo cartão de vacinas");
    expect(state.attendance).toHaveBeenLastCalledWith({ unitId: session.activeUnitId, patientId: other.id });
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });
  it("com leitura de faltas recusada (403), cria sem nota nem erro", async () => {
    const reader = createAppointmentsMock({ ...session, permissions: ["appointments.read"] }, db);
    state.attendance.mockImplementation((query) => reader.attendance(query));
    state.query = `patientId=${db.patients[0]!.id}`;
    const user = userEvent.setup();
    mount(<NewAppointmentPage />);
    await user.click(await screen.findByRole("button", { name: /Adicionar Vacina.*Dose 1/ }));
    await user.click(await screen.findByRole("button", { name: "11:00 · 3 de 3 livres" }));
    expect(state.attendance).toHaveBeenCalledExactlyOnceWith({
      unitId: session.activeUnitId,
      patientId: db.patients[0]!.id,
    });
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    expect(await screen.findByRole("heading", { name: "Agendamento criado" })).toBeVisible();
  });
});

describe("Próximas doses do esquema (A2)", () => {
  const vaccineName = "Vacina de esquema de demonstração";
  const secondDose = `${vaccineName} · 2ª dose`;
  const section = () => within(screen.getByRole("region", { name: "Próximas doses do esquema" }));
  async function createSource() {
    return api().create({
      unitId: session.activeUnitId!,
      patientId: db.patients[0]!.id,
      startsAt: "2026-11-24T14:00:00.000Z",
      items: [{ vaccineId: db.vaccines.find((v) => v.cardGroup === "hpv")!.id }],
    });
  }
  async function createFromScreen(user: ReturnType<typeof userEvent.setup>) {
    state.query = `patientId=${db.patients[0]!.id}`;
    mount(<NewAppointmentPage />);
    await user.click(
      await screen.findByRole("button", { name: `Adicionar ${vaccineName} · sem preço na unidade · A vender` }),
    );
    await user.click(await screen.findByRole("button", { name: "11:00 · 3 de 3 livres" }));
    await user.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    await screen.findByRole("heading", { name: "Agendamento criado" });
  }
  it("propõe a 2ª dose marcada, deixa a 3ª fora do prazo e cria/recarrega sem vender", async () => {
    const user = userEvent.setup();
    await createFromScreen(user);
    const checkbox = await section().findByRole("checkbox", { name: `${secondDose} · 24/12/2026 às 11:00` });
    expect(checkbox).toBeChecked();
    expect(section().getAllByRole("checkbox")).toHaveLength(1);
    expect(section().getByText("Fora do prazo da agenda (até 22/02/2027). Marque mais perto da data.")).toBeVisible();
    expect(section().getAllByText("A vender na chegada")).toHaveLength(2);
    expect(section().getByText("3 vagas livres")).toBeVisible();
    await user.click(section().getByRole("button", { name: "Agendar 1 dose" }));
    const heading = await section().findByRole("heading", { name: "1 agendamento criado" });
    expect(heading.parentElement).toHaveAttribute("role", "status");
    expect(heading).toHaveFocus();
    expect(db.appointments).toHaveLength(2);
    const created = db.appointments[1]!;
    expect(created).toMatchObject({
      date: "2026-12-24",
      time: "11:00",
      items: [expect.objectContaining({ toSell: true })],
    });
    expect(section().getByRole("link", { name: "Ver agendamento de 24/12/2026 às 11:00" })).toHaveAttribute(
      "href",
      `/agendamentos/${created.id}`,
    );
    await waitFor(() => expect(state.seriesPlan).toHaveBeenCalledTimes(2));
    expect(section().queryByRole("checkbox")).not.toBeInTheDocument();
    expect(section().queryByRole("heading", { name: secondDose })).not.toBeInTheDocument();
    expect(section().getByRole("heading", { name: `${vaccineName} · 3ª dose` })).toBeVisible();
    expect(state.sale).not.toHaveBeenCalled();
    expect(state.push).not.toHaveBeenCalled();
  });
  it("muda o dia e a hora, começa no dia proposto e permite desmarcar", async () => {
    const user = userEvent.setup();
    await createFromScreen(user);
    const checkbox = await section().findByRole("checkbox");
    await user.click(checkbox);
    expect(section().getByRole("button", { name: "Agendar as 0 doses" })).toBeDisabled();
    await user.click(section().getByRole("button", { name: `Mudar dia e hora de ${secondDose}` }));
    const dialog = within(screen.getByRole("dialog"));
    const day = await dialog.findByLabelText("Dia");
    expect(day).toHaveValue("2026-12-24");
    fireEvent.change(day, { target: { value: "2026-12-28" } });
    await user.click(await dialog.findByRole("button", { name: "14:00 · 3 de 3 livres" }));
    expect(section().getByRole("checkbox", { name: `${secondDose} · 28/12/2026 às 14:00` })).toBeChecked();
    expect(section().getByRole("button", { name: `Mudar dia e hora de ${secondDose}` })).toHaveFocus();
    await user.click(section().getByRole("button", { name: "Agendar 1 dose" }));
    await section().findByRole("heading", { name: "1 agendamento criado" });
    expect(state.createSeries).toHaveBeenCalledWith(db.appointments[0]!.id, {
      appointments: [
        {
          startsAt: "2026-12-28T17:00:00.000Z",
          items: [{ vaccineId: db.vaccines.find((v) => v.cardGroup === "hpv")!.id }],
        },
      ],
    });
    expect(db.appointments[1]).toMatchObject({ date: "2026-12-28", time: "14:00" });
  });
  it("mostra na dose o erro de dia fechado e não cria nada do lote", async () => {
    const user = userEvent.setup();
    await createFromScreen(user);
    const checkbox = await section().findByRole("checkbox");
    await api().createException(session.activeUnitId!, {
      date: "2026-12-24",
      kind: "closed",
      reason: "Fechamento de demonstração",
    });
    const before = structuredClone(db.appointments);
    await user.click(section().getByRole("button", { name: "Agendar 1 dose" }));
    const row = within(checkbox.closest("li")!);
    expect(await row.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("appointment.slot_unavailable").message);
    expect(checkbox).toHaveAttribute("aria-invalid", "true");
    expect(db.appointments).toEqual(before);
    expect(section().queryByRole("heading", { name: "1 agendamento criado" })).not.toBeInTheDocument();
  });
  it("informa a falta de nascimento e a ausência de próximas doses", async () => {
    db.patients[0]!.birthDate = null;
    await createFromScreen(userEvent.setup());
    expect(await section().findByRole("note")).toHaveTextContent(
      "Sem a data de nascimento no cadastro, só as doses de pacote têm proposta.",
    );
    expect(
      section().getByText(
        "Nenhuma dose seguinte a agendar: o esquema destas vacinas termina aqui ou as próximas já têm horário.",
      ),
    ).toBeVisible();
    expect(section().queryByRole("checkbox")).not.toBeInTheDocument();
  });
  it("omite toda a seção se a leitura for recusada com 403", async () => {
    const reader = createAppointmentsMock({ ...session, permissions: ["appointments.read"] }, db);
    state.seriesPlan.mockImplementation((id) => reader.seriesPlan(id));
    await createFromScreen(userEvent.setup());
    await waitFor(() => expect(state.seriesPlan).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Próximas doses do esquema" })).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("consulta o esquema no detalhe só depois do clique e recarrega após criar", async () => {
    const source = await createSource();
    const user = userEvent.setup();
    mount(<AppointmentDetailPage id={source.id} />);
    const open = await screen.findByRole("button", { name: "Ver as próximas doses do esquema" });
    expect(state.seriesPlan).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "Próximas doses do esquema" })).not.toBeInTheDocument();
    await user.click(open);
    await section().findByRole("checkbox");
    expect(state.seriesPlan).toHaveBeenCalledExactlyOnceWith(source.id);
    await user.click(section().getByRole("button", { name: "Agendar 1 dose" }));
    await section().findByRole("heading", { name: "1 agendamento criado" });
    await waitFor(() => expect(state.seriesPlan).toHaveBeenCalledTimes(2));
    expect(db.appointments).toHaveLength(2);
  });
  it.each(["sem permissão", "cancelado"])("não oferece o esquema no detalhe %s", async (scenario) => {
    const source = await createSource();
    if (scenario === "cancelado") await api().cancel(source.id, { version: source.version, reason: "patient_request" });
    mount(
      <AppointmentDetailPage id={source.id} />,
      scenario === "sem permissão" ? { ...session, permissions: ["appointments.read"] } : session,
    );
    await screen.findByRole("button", { name: "Atualizar agendamento" });
    expect(screen.queryByRole("button", { name: "Ver as próximas doses do esquema" })).not.toBeInTheDocument();
    expect(state.seriesPlan).not.toHaveBeenCalled();
  });
  it("informa quando a origem foi encerrada antes da leitura", async () => {
    const source = await createSource();
    await api().cancel(source.id, { version: source.version, reason: "patient_request" });
    mount(<AppointmentSeries appointment={source} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Este agendamento não está mais aberto.");
  });
  it("oferece recarregar a proposta após falha de leitura", async () => {
    const source = await createSource();
    state.seriesPlan.mockRejectedValueOnce(new ProblemError(problemFromCode("appointment.schedule_not_configured")));
    const user = userEvent.setup();
    mount(<AppointmentSeries appointment={source} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      C.problemCodeInfo("appointment.schedule_not_configured").message,
    );
    await user.click(screen.getByRole("button", { name: "Recarregar" }));
    expect(await section().findByRole("checkbox")).toBeChecked();
  });
  it("trava o duplo clique enquanto o lote está pendente", async () => {
    const source = await createSource();
    let finish!: (result: C.AppointmentSeriesCreated) => void;
    state.createSeries.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const user = userEvent.setup();
    mount(<AppointmentSeries appointment={source} />);
    const submit = await section().findByRole("button", { name: "Agendar 1 dose" });
    await user.dblClick(submit);
    expect(state.createSeries).toHaveBeenCalledTimes(1);
    expect(submit).toBeDisabled();
    expect(section().getByRole("checkbox")).toBeDisabled();
    finish(await api().createSeries(source.id, state.createSeries.mock.calls[0]![1]));
    await section().findByRole("heading", { name: "1 agendamento criado" });
  });
  it("sem vaga no esquema, o horário lotado não pode ser escolhido", async () => {
    const source = await createSource();
    db.schedules[0]!.maxAdvanceDays = 30;
    db.schedules[0]!.capacityPerSlot = 1;
    db.schedules[0]!.hours = [{ weekday: 4, start: "11:00", end: "11:30" }];
    const other = { ...db.patients[0]!, id: appointmentMockId(80), name: "Bia Exemplo" };
    db.patients.push(other);
    await api().create({
      unitId: source.unitId,
      patientId: other.id,
      startsAt: "2026-12-24T14:00:00.000Z",
      items: [{ vaccineId: source.items[0]!.vaccine.id }],
    });
    const user = userEvent.setup();
    mount(<AppointmentSeries appointment={source} />);
    expect(await section().findByText("Sem vaga: escolha outro dia")).toBeVisible();
    expect(section().queryByRole("checkbox")).not.toBeInTheDocument();
    await user.click(section().getByRole("button", { name: `Escolher dia e hora de ${secondDose}` }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(await dialog.findByLabelText("Dia"), { target: { value: "2026-12-24" } });
    const slot = await dialog.findByRole("button", { name: "11:00 · 0 de 1 livres · Lotado" });
    expect(slot).toBeDisabled();
    expect(dialog.queryByRole("checkbox", { name: "Encaixe" })).not.toBeInTheDocument();
    expect(state.createSeries).not.toHaveBeenCalled();
  });
  it("agrupa vacinas no mesmo horário e associa o erro a todas as doses daquele horário", async () => {
    db.vaccines[0]!.cardGroup = "mmr";
    const source = await api().create({
      unitId: session.activeUnitId!,
      patientId: db.patients[0]!.id,
      startsAt: "2026-11-24T14:00:00.000Z",
      items: [{ vaccineId: db.vaccines[0]!.id }, { vaccineId: db.vaccines.find((v) => v.cardGroup === "hpv")!.id }],
    });
    const user = userEvent.setup();
    mount(<AppointmentSeries appointment={source} />);
    await section().findByRole("button", { name: "Agendar as 2 doses" });
    await api().createException(source.unitId, {
      date: "2026-12-24",
      kind: "closed",
      reason: "Fechamento de demonstração",
    });
    await user.click(section().getByRole("button", { name: "Agendar as 2 doses" }));
    await waitFor(() =>
      expect(
        section()
          .getAllByRole("checkbox")
          .every((checkbox) => checkbox.getAttribute("aria-invalid") === "true"),
      ).toBe(true),
    );
    for (const checkbox of section().getAllByRole("checkbox")) {
      expect(within(checkbox.closest("li")!).getByRole("alert")).toHaveTextContent(
        C.problemCodeInfo("appointment.slot_unavailable").message,
      );
    }
    expect(state.createSeries.mock.calls[0]![1].appointments).toHaveLength(1);
    expect(state.createSeries.mock.calls[0]![1].appointments[0]!.items).toHaveLength(2);
    expect(db.appointments).toHaveLength(1);
    db.exceptions = [];
    await user.click(section().getByRole("button", { name: "Agendar as 2 doses" }));
    await section().findByRole("heading", { name: "1 agendamento criado" });
    expect(db.appointments[1]!.items).toHaveLength(2);
  });
  it("mapeia appointments.N pela ordem enviada, mesmo após reordenar horários na tela", async () => {
    db.vaccines[0]!.cardGroup = "mmr";
    const source = await api().create({
      unitId: session.activeUnitId!,
      patientId: db.patients[0]!.id,
      startsAt: "2026-11-24T14:00:00.000Z",
      items: [{ vaccineId: db.vaccines[0]!.id }, { vaccineId: db.vaccines.find((v) => v.cardGroup === "hpv")!.id }],
    });
    const user = userEvent.setup();
    mount(<AppointmentSeries appointment={source} />);
    const changes = await section().findAllByRole("button", { name: /Mudar dia e hora/ });
    await user.click(changes[0]!);
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(await dialog.findByLabelText("Dia"), { target: { value: "2026-12-28" } });
    await user.click(await dialog.findByRole("button", { name: "11:00 · 3 de 3 livres" }));
    await api().createException(source.unitId, {
      date: "2026-12-28",
      kind: "closed",
      reason: "Fechamento de demonstração",
    });
    await user.click(section().getByRole("button", { name: "Agendar as 2 doses" }));
    const rows = section()
      .getAllByRole("checkbox")
      .map((checkbox) => within(checkbox.closest("li")!));
    expect(await rows[0]!.findByRole("alert")).toHaveTextContent(
      C.problemCodeInfo("appointment.slot_unavailable").message,
    );
    expect(rows[1]!.queryByRole("alert")).not.toBeInTheDocument();
    expect(state.createSeries.mock.calls[0]![1].appointments.map((entry) => entry.startsAt)).toEqual([
      "2026-12-24T14:00:00.000Z",
      "2026-12-28T14:00:00.000Z",
    ]);
    expect(db.appointments).toHaveLength(1);
  });
  it("limita horários distintos a oito e conta as doses selecionadas", async () => {
    const source = await createSource();
    const plan = await api().seriesPlan(source.id);
    const dose = plan.items[0]!;
    state.seriesPlan.mockResolvedValueOnce(
      C.AppointmentSeriesPlanSchema.parse({
        ...plan,
        items: Array.from({ length: 9 }, (_, index) => ({
          ...dose,
          time: `${String(index + 8).padStart(2, "0")}:00`,
          startsAt: C.instantOf(dose.date!, `${String(index + 8).padStart(2, "0")}:00`, plan.timezone).toISOString(),
        })),
      }),
    );
    const user = userEvent.setup();
    mount(<AppointmentSeries appointment={source} />);
    expect(await section().findByRole("button", { name: "Agendar as 9 doses" })).toBeDisabled();
    const changeNames = section()
      .getAllByRole("button", { name: /Mudar dia e hora/ })
      .map((button) => button.getAttribute("aria-label"));
    expect(new Set(changeNames).size).toBe(9);
    expect(section().getByRole("alert")).toHaveTextContent("Marque no máximo 8 horários de uma vez");
    await user.click(section().getAllByRole("checkbox")[0]!);
    expect(section().getByRole("button", { name: "Agendar as 8 doses" })).toBeEnabled();
    expect(section().queryByRole("alert")).not.toBeInTheDocument();
    expect(state.createSeries).not.toHaveBeenCalled();
  });
  it("exibe a cobertura de pacote recebida no contrato sem calcular nem vender", async () => {
    const source = await createSource();
    const plan = await api().seriesPlan(source.id);
    // O mock da agenda não calcula propostas pela base package; exercitamos a resposta tipada da API.
    state.seriesPlan.mockResolvedValueOnce(
      C.AppointmentSeriesPlanSchema.parse({
        ...plan,
        unavailable: "no_birth_date",
        items: [
          {
            ...plan.items[0],
            dose: null,
            basis: "package",
            entitlementId: db.entitlements[0]!.id,
            package: { packageId: appointmentMockId(90), packageName: "Pacote de demonstração" },
          },
        ],
      }),
    );
    mount(<AppointmentSeries appointment={source} />);
    expect(
      await section().findByRole("checkbox", { name: `${vaccineName} · próxima dose do pacote · 24/12/2026 às 11:00` }),
    ).toBeChecked();
    expect(section().getByText("Dose já vendida · Pacote de demonstração")).toBeVisible();
    expect(section().getByText(/Pelo intervalo do pacote/)).toBeVisible();
    expect(section().getByRole("note")).toBeVisible();
    expect(state.sale).not.toHaveBeenCalled();
  });
});

describe("M07c · encaixe e horário padrão", () => {
  async function openFitIn(user: ReturnType<typeof userEvent.setup>, profile = "gerente" as "gerente" | "recepcao") {
    mount(<AgendaPage />, getMockSession(profile));
    const button = await screen.findByRole("button", { name: "+ Encaixe" });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    await choosePatient(user);
    await user.click(await screen.findByRole("button", { name: /Adicionar Vacina de demonstração.*A vender/ }));
  }
  it.each(["slot", "extra", "walk_in"] as const)("registra %s com pessoa e doses compartilhadas", async (mode) => {
    const user = userEvent.setup();
    await openFitIn(user);
    await user.click(screen.getByRole("radio", { name: C.APPOINTMENT_FIT_IN_MODE_LABELS[mode] }));
    if (mode === "extra") await user.selectOptions(screen.getByLabelText("Motivo do encaixe extraordinário"), "travel");
    await user.click(screen.getByRole("button", { name: "Entrar na fila" }));
    expect(await screen.findByText("Ana Exemplo entrou na fila")).toBeVisible();
    expect(state.fitIn).toHaveBeenCalledWith(
      expect.objectContaining({ mode, patientId: db.patients[0]!.id, items: [{ vaccineId: db.vaccines[0]!.id }] }),
    );
    const queue = await api().queue({ unitId: session.activeUnitId! });
    expect(queue.waiting).toHaveLength(1);
    expect(queue.waiting[0]!.slotted).toBe(mode === "slot");
    expect(queue.waiting[0]!.kind).toBe(mode === "walk_in" ? "walk_in" : "fit_in");
  });
  it("recepção não pode selecionar extraordinário", async () => {
    const user = userEvent.setup();
    await openFitIn(user, "recepcao");
    expect(screen.getByRole("radio", { name: "Encaixe extraordinário" })).toBeDisabled();
    expect(screen.getByText(/Precisa do Gerente/)).toBeVisible();
  });
  it.each(["appointment.unit_closed", "appointment.no_free_slot_today", "appointment.patient_conflict"] as const)(
    "mostra detail de %s e alternativas quando faltam horários",
    async (code) => {
      const user = userEvent.setup();
      await openFitIn(user);
      state.error = new ProblemError(problemFromCode(code, { detail: "Explicação específica da unidade" }));
      await user.click(screen.getByRole("button", { name: "Entrar na fila" }));
      expect((await screen.findAllByText("Explicação específica da unidade"))[0]).toBeVisible();
      if (code === "appointment.no_free_slot_today") {
        await user.click(screen.getByRole("button", { name: "Trocar para extraordinário" }));
        expect(screen.getByRole("radio", { name: "Encaixe extraordinário" })).toBeChecked();
        await user.click(screen.getByRole("button", { name: "Trocar para demanda espontânea" }));
        expect(screen.getByRole("radio", { name: C.APPOINTMENT_FIT_IN_MODE_LABELS.walk_in })).toBeChecked();
      }
      expect(db.appointments).toHaveLength(0);
    },
  );
  it("desabilita encaixe no feriado e explica o fechamento", async () => {
    vi.setSystemTime(new Date("2026-12-08T13:00:00Z"));
    mount(<AgendaPage />);
    await screen.findByText(/Encaixe: Feriado: Nossa Senhora da Conceição/);
    expect(screen.getByRole("button", { name: "+ Encaixe" })).toBeDisabled();
  });
  it("novo agendamento usa o startsAt válido mesmo sem grade própria", async () => {
    db.schedules = [];
    state.query = "startsAt=2026-11-25T14%3A30%3A00.000Z";
    const user = userEvent.setup();
    mount(<NewAppointmentPage />);
    await choosePatient(user);
    await user.click(await screen.findByRole("button", { name: /Adicionar Vacina de demonstração.*A vender/ }));
    expect(screen.getByLabelText("Dia")).toHaveValue("2026-11-25");
    expect(await screen.findByRole("button", { name: "11:30 · 1 de 1 livres" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    await screen.findByRole("heading", { name: "Agendamento criado" });
    expect(state.create).toHaveBeenCalledWith(expect.objectContaining({ startsAt: "2026-11-25T14:30:00.000Z" }));
  });
  it("startsAt inválido não seleciona horário", async () => {
    state.query = "startsAt=nao-e-uma-data";
    const user = userEvent.setup();
    mount(<NewAppointmentPage />);
    await choosePatient(user);
    await user.click(await screen.findByRole("button", { name: /Adicionar Vacina de demonstração.*A vender/ }));
    expect(screen.getByRole("button", { name: "Confirmar agendamento" })).toBeDisabled();
    expect(screen.getByLabelText("Dia")).toHaveValue("2026-11-24");
  });
  it("configurações mostram feriados e lei, confirmam reset e abrem editor do padrão", async () => {
    const user = userEvent.setup();
    mount(<AppointmentSchedulePage />);
    expect(await screen.findByRole("heading", { name: "Horário próprio da unidade" })).toBeVisible();
    const holidays = within(screen.getByRole("region", { name: "Feriados do ano" }));
    expect(holidays.getByText(/08\/12\/2026 · Nossa Senhora da Conceição/)).toBeVisible();
    expect(holidays.getAllByText(/1.391\/1967/).length).toBeGreaterThan(0);
    expect(holidays.getByText(/Ponto facultativo não fecha/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Voltar ao padrão da rede" }));
    expect(db.schedules).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Confirmar padrão da rede" }));
    expect(await screen.findByRole("heading", { name: "Horário padrão da rede" })).toBeVisible();
    expect(db.schedules).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Usar horário próprio" }));
    expect(await screen.findByLabelText("Vagas por horário")).toHaveValue(1);
    fireEvent.change(holidays.getByLabelText("Ano"), { target: { value: "2027" } });
    expect(holidays.getByText(/08\/12\/2027 · Nossa Senhora da Conceição/)).toBeVisible();
  });
});

describe("T-0077 · escolher a vacina ao agendar", () => {
  const unpricedName = "Vacina de esquema de demonstração";
  const unpricedButton = `Adicionar ${unpricedName} · sem preço na unidade · A vender`;
  const warning = "Sem preço nesta unidade: cadastre o preço antes da chegada, senão a venda não fecha.";
  const catalog = () => within(screen.getByRole("list", { name: "Vacinas do catálogo" }));
  const selected = (n = 1) => within(screen.getByRole("button", { name: `Remover dose ${n}` }).closest("li")!);
  async function openNew() {
    const user = userEvent.setup();
    state.query = `patientId=${db.patients[0]!.id}`;
    mount(<NewAppointmentPage />, getMockSession("recepcao"));
    await screen.findByRole("button", { name: unpricedButton });
    return user;
  }

  it("lista o catálogo completo, preços e situação textual para a Recepção", async () => {
    const user = await openNew();
    expect(screen.getByRole("heading", { name: "2. Qual vacina?" })).toBeVisible();
    expect(screen.getByText("Escolha até 10 doses (0/10).")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Doses já compradas" })).toBeVisible();
    expect(catalog().getAllByRole("button")).toHaveLength(3);
    expect(
      catalog().getByRole("button", { name: "Adicionar Vacina de demonstração · R$ 120,00 · A vender" }),
    ).toBeVisible();
    const annual = catalog().getByRole("button", {
      name: "Adicionar Vacina anual de demonstração · R$ 95,00 · A vender",
    });
    expect(annual).toBeVisible();
    expect(catalog().getByRole("button", { name: unpricedButton })).toBeEnabled();
    expect(screen.getByText("3 vacinas")).toHaveAttribute("aria-live", "polite");
    expect(state.vaccineOptions).toHaveBeenCalledExactlyOnceWith({ unitId: session.activeUnitId });
    await user.click(annual);
    expect(selected().getByText("Vacina anual de demonstração · A vender · R$ 95,00")).toBeVisible();
    expect(selected().queryByText(warning)).not.toBeInTheDocument();
  });

  it("busca sem diferença de caixa ou acentos, anuncia a contagem e recupera a lista ao limpar", async () => {
    const user = await openNew();
    const search = screen.getByRole("searchbox", { name: "Buscar vacina" });
    expect(screen.getByText("Buscar vacina", { selector: "label" })).toBeVisible();
    for (const [term, expected] of [
      ["ANUAL", "Vacina anual de demonstração"],
      ["ESQUEMA", unpricedName],
    ]) {
      await user.clear(search);
      await user.type(search, term!);
      expect(catalog().getAllByRole("button")).toHaveLength(1);
      expect(catalog().getByRole("button")).toHaveTextContent(expected!);
      expect(screen.getByText("1 vacina")).toHaveAttribute("aria-live", "polite");
    }
    await user.clear(search);
    await user.type(search, "DEMONSTRACAO");
    expect(catalog().getAllByRole("button")).toHaveLength(3);
    await user.clear(search);
    await user.type(search, "inexistente");
    expect(screen.getByText('Nenhuma vacina encontrada para "inexistente".')).toBeVisible();
    expect(screen.getByText("0 vacinas")).toHaveAttribute("aria-live", "polite");
    expect(screen.queryByRole("list", { name: "Vacinas do catálogo" })).not.toBeInTheDocument();
    await user.clear(search);
    expect(catalog().getAllByRole("button")).toHaveLength(3);
    expect(screen.getByText("3 vacinas")).toBeVisible();
  });

  it("agenda sem preços ou doses compradas, avisa e envia somente vaccineId", async () => {
    db.vaccinePrices = {};
    db.entitlements = [];
    const user = await openNew();
    expect(screen.getByText("Nenhuma dose comprada pendente.")).toBeVisible();
    expect(catalog().getAllByRole("button", { name: /sem preço na unidade · A vender$/ })).toHaveLength(3);
    await user.click(catalog().getByRole("button", { name: unpricedButton }));
    expect(selected().getByText(`${unpricedName} · A vender · sem preço na unidade`)).toBeVisible();
    expect(selected().getByText(warning)).toBeVisible();
    expect(selected().queryByText(/Dose comprada/)).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "11:00 · 3 de 3 livres" }));
    await user.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    expect(await screen.findByRole("heading", { name: "Agendamento criado" })).toBeVisible();
    expect(state.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        items: [{ vaccineId: db.vaccines.find((v) => v.name === unpricedName)!.id }],
      }),
    );
    expect(state.sale).not.toHaveBeenCalled();
  });

  it.each(["2026-11-24", "2026-11-26"])(
    "prioriza a vacina sugerida em %s e mantém a ordem das demais",
    async (dueFrom) => {
      db.patients[0]!.nextDoses = [{ group: "hpv", dose: "D1", dueFrom, note: null }];
      const user = await openNew();
      const buttons = catalog().getAllByRole("button");
      expect(buttons.map((b) => b.textContent)).toEqual([
        unpricedButton,
        "Adicionar Vacina anual de demonstração · R$ 95,00 · A vender",
        "Adicionar Vacina de demonstração · R$ 120,00 · A vender",
      ]);
      const label = dueFrom === "2026-11-24" ? "Pelo cartão: já pode tomar" : "Pelo cartão: a partir de 26/11/2026";
      expect(within(buttons[0]!.closest("li")!).getByText(label)).toBeVisible();
      await user.click(buttons[0]!);
      expect(selected().getByText(label)).toBeVisible();
    },
  );

  it.each(["vazio", "inativas"])("mostra catálogo %s sem confundir com busca sem resultado", async (kind) => {
    if (kind === "vazio") db.vaccines = [];
    else
      db.vaccines.forEach((v) => {
        v.active = false;
      });
    state.query = `patientId=${db.patients[0]!.id}`;
    mount(<NewAppointmentPage />);
    expect(
      await screen.findByText("Nenhuma vacina ativa no catálogo da rede. Peça ao administrador para cadastrar."),
    ).toBeVisible();
    expect(screen.getByText("0 vacinas")).toBeVisible();
    expect(screen.queryByText(/Nenhuma vacina encontrada/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /· A vender$/ })).not.toBeInTheDocument();
  });

  it("mostra carregamento e permite tentar novamente sem enviar o formulário", async () => {
    let resolveOptions!: (value: C.AppointmentVaccineOptions) => void;
    state.vaccineOptions.mockRejectedValueOnce(new Error("Falha sintética"));
    state.vaccineOptions.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOptions = resolve;
      }),
    );
    state.query = `patientId=${db.patients[0]!.id}`;
    const user = userEvent.setup();
    mount(<NewAppointmentPage />);
    expect(await screen.findByText("Não foi possível carregar os dados.")).toBeVisible();
    await user.click(await screen.findByRole("button", { name: /Adicionar Vacina.*Dose 1/ }));
    await user.click(await screen.findByRole("button", { name: "11:00 · 3 de 3 livres" }));
    expect(screen.getByRole("button", { name: "Confirmar agendamento" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Carregando…")).toHaveAttribute("role", "status");
    expect(state.create).not.toHaveBeenCalled();
    resolveOptions(await api().vaccineOptions({ unitId: session.activeUnitId! }));
    expect(await screen.findByRole("button", { name: unpricedButton })).toBeVisible();
    expect(state.vaccineOptions).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
  });

  it("permite navegar da busca à lista e adicionar pelo teclado", async () => {
    const user = await openNew();
    await user.click(screen.getByRole("searchbox", { name: "Buscar vacina" }));
    await user.tab();
    expect(screen.getByRole("list", { name: "Vacinas do catálogo" })).toHaveFocus();
    await user.tab();
    expect(catalog().getAllByRole("button")[0]).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Remover dose 1" })).toBeVisible();
    expect(state.create).not.toHaveBeenCalled();
  });

  it("desabilita todos os botões de adicionar em 10 doses e libera após remover", async () => {
    const user = await openNew();
    const purchased = screen.getByRole("button", { name: /Adicionar Vacina.*Dose 1/ });
    await user.click(purchased);
    expect(purchased).toBeDisabled();
    expect(selected().getByText("Vacina de demonstração · Dose comprada")).toBeVisible();
    const add = catalog().getByRole("button", { name: unpricedButton });
    for (let n = 0; n < 9; n++) await user.click(add);
    expect(screen.getByText("Escolha até 10 doses (10/10).")).toBeVisible();
    for (const button of screen.getAllByRole("button", { name: /^Adicionar / })) expect(button).toBeDisabled();
    expect(screen.getAllByRole("button", { name: /^Remover dose \d+$/ })).toHaveLength(10);
    await user.click(screen.getByRole("button", { name: "Remover dose 1" }));
    expect(screen.getByText("Escolha até 10 doses (9/10).")).toBeVisible();
    for (const button of screen.getAllByRole("button", { name: /^Adicionar / })) expect(button).toBeEnabled();
  });

  it("o + Encaixe também lista, seleciona e envia a vacina sem preço", async () => {
    const user = userEvent.setup();
    mount(<AgendaPage />, getMockSession("recepcao"));
    const open = await screen.findByRole("button", { name: "+ Encaixe" });
    await waitFor(() => expect(open).toBeEnabled());
    await user.click(open);
    await choosePatient(user);
    const dialog = within(screen.getByRole("dialog", { name: "Encaixe na unidade ativa" }));
    expect(dialog.getByRole("searchbox", { name: "Buscar vacina" })).toBeVisible();
    await user.click(await dialog.findByRole("button", { name: unpricedButton }));
    expect(dialog.getByText(`${unpricedName} · A vender · sem preço na unidade`)).toBeVisible();
    expect(dialog.getByText(warning)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Entrar na fila" }));
    expect(await screen.findByText("Ana Exemplo entrou na fila")).toBeVisible();
    expect(state.fitIn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        items: [{ vaccineId: db.vaccines.find((v) => v.name === unpricedName)!.id }],
      }),
    );
  });
});

describe("T-0080 · cadastro sem sair do agendamento", () => {
  async function openNew(term = "Pessoa Sintética Nova") {
    const user = userEvent.setup();
    mount(<NewAppointmentPage />, getMockSession("recepcao"));
    await user.type(await screen.findByLabelText("Buscar pessoa por nome"), term);
    await user.click(screen.getByRole("button", { name: "Cadastrar nova pessoa" }));
    return user;
  }
  async function fillAdult(user: ReturnType<typeof userEvent.setup>) {
    fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: "1992-02-02" } });
    await user.selectOptions(screen.getByLabelText(/^Sexo/), "not_informed");
    await user.type(screen.getByLabelText(/^CPF/), generatedCpf(900));
    await user.type(screen.getByLabelText("Telefone"), "82999998888");
  }
  function duplicate(active = true, exact = false) {
    db.patients[0]!.active = active;
    const candidate = C.PatientDuplicateCandidateSchema.parse({
      id: db.patients[0]!.id,
      displayName: db.patients[0]!.name,
      birthDate: "1996-01-01",
      cpfHint: null,
      registeredUnitName: "Unidade exemplo",
      reason: exact ? "cpf" : "name_and_birth_date",
      status: active ? "active" : "inactive",
    });
    state.duplicateCheck.mockResolvedValueOnce({ exact: exact ? candidate : null, possible: exact ? [] : [candidate] });
  }
  async function openFitIn() {
    const user = userEvent.setup();
    mount(<AgendaPage />, getMockSession("recepcao"));
    const open = await screen.findByRole("button", { name: "+ Encaixe" });
    await waitFor(() => expect(open).toBeEnabled());
    await user.click(open);
    await user.click(screen.getByRole("button", { name: "Cadastrar nova pessoa" }));
    return user;
  }

  it("mostra cadastro só com patients.write, inclusive com appointments.manage sem essa permissão", async () => {
    const allowed = mount(<NewAppointmentPage />, getMockSession("recepcao"));
    expect(await screen.findByRole("button", { name: "Cadastrar nova pessoa" })).toBeVisible();
    allowed.unmount();
    const session = getMockSession("recepcao");
    mount(<NewAppointmentPage />, {
      ...session,
      permissions: session.permissions.filter((p) => p !== "patients.write"),
    });
    await screen.findByLabelText("Buscar pessoa por nome");
    expect(screen.queryByRole("button", { name: "Cadastrar nova pessoa" })).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Buscar pessoa por nome"), "Inexistente");
    expect(await screen.findByText('Nenhuma pessoa ativa encontrada para "Inexistente".')).toHaveAttribute(
      "role",
      "status",
    );
    expect(screen.queryByText(/Se a pessoa ainda não tem cadastro/)).not.toBeInTheDocument();
  });
  it("informa o termo sem resultado e orienta cadastrar na mesma tela", async () => {
    const user = userEvent.setup();
    mount(<NewAppointmentPage />);
    await user.type(await screen.findByLabelText("Buscar pessoa por nome"), "Inexistente");
    expect(await screen.findByText('Nenhuma pessoa ativa encontrada para "Inexistente".')).toHaveAttribute(
      "role",
      "status",
    );
    expect(
      screen.getByText("Se a pessoa ainda não tem cadastro, cadastre aqui mesmo, sem sair do agendamento."),
    ).toBeVisible();
  });
  it("abre pelo teclado, preenche o nome, mantém títulos e devolve o foco e o termo ao cancelar", async () => {
    const user = userEvent.setup();
    mount(<NewAppointmentPage />);
    const search = await screen.findByLabelText("Buscar pessoa por nome");
    await user.type(search, "  Pessoa Sintética Nova  ");
    await user.tab();
    expect(screen.getByRole("button", { name: "Cadastrar nova pessoa" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: "Cadastro novo", level: 3 })).toHaveFocus();
    expect(screen.getByRole("heading", { name: "1. Pessoa", level: 2 })).toBeVisible();
    for (const name of ["Comece pelo CPF", "Dados pessoais", "Endereço"])
      expect(screen.getByRole("heading", { name, level: 3 })).toBeVisible();
    expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("Pessoa Sintética Nova");
    expect(screen.queryByLabelText("Papel da pessoa")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Buscar pessoa por nome")).not.toBeInTheDocument();
    expect(state.push).not.toHaveBeenCalled();
    await user.tab();
    expect(screen.getByLabelText(/^CPF/)).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.getByLabelText("Buscar pessoa por nome")).toHaveValue("  Pessoa Sintética Nova  ");
    expect(screen.getByRole("button", { name: "Cadastrar nova pessoa" })).toHaveFocus();
  });
  it.each(["Nome123", "12345678900", "Al", "A -"])("não usa %s como nome inicial", async (term) => {
    await openNew(term);
    expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("");
  });
  it("cria adulto como paciente e envia o id novo ao confirmar o agendamento", async () => {
    const user = await openNew();
    await fillAdult(user);
    await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
    expect(
      await screen.findByText("Cadastro criado. Pessoa escolhida para o agendamento: Pessoa Sintética Nova."),
    ).toHaveAttribute("role", "status");
    expect(state.patientCreate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ isPatient: true, fullName: "Pessoa Sintética Nova" }),
    );
    expect(screen.getByRole("heading", { name: "2. Qual vacina?" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Cadastro novo" })).not.toBeInTheDocument();
    expect(state.push).not.toHaveBeenCalled();
    const created = db.patients.find((p) => p.name === "Pessoa Sintética Nova")!;
    await user.click(await screen.findByRole("button", { name: /Adicionar Vacina de demonstração.*A vender/ }));
    await user.click(await screen.findByRole("button", { name: "11:00 · 3 de 3 livres" }));
    await user.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    await screen.findByRole("heading", { name: "Agendamento criado" });
    expect(state.create).toHaveBeenCalledWith(expect.objectContaining({ patientId: created.id }));
  });
  it.each([false, true])("escolhe duplicado ativo (identificador exato: %s) sem criar nem navegar", async (exact) => {
    const user = await openNew();
    await fillAdult(user);
    duplicate(true, exact);
    await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("link", { name: "Abrir" })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Agendar para esta pessoa: Ana Exemplo" }));
    expect(await screen.findByRole("heading", { name: "2. Qual vacina?" })).toBeVisible();
    expect(screen.getByText("Pessoa escolhida para o agendamento: Ana Exemplo.")).toHaveAttribute("role", "status");
    expect(state.patientGet).toHaveBeenCalledWith(db.patients[0]!.id);
    expect(state.patientCreate).not.toHaveBeenCalled();
    expect(state.push).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Trocar pessoa" }));
    expect(screen.getByLabelText("Buscar pessoa por nome")).toHaveValue("");
  });
  it("mantém o formulário e alerta para duplicado inativo", async () => {
    const user = await openNew();
    await fillAdult(user);
    duplicate(false);
    await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
    await user.click(await screen.findByRole("button", { name: "Agendar para esta pessoa: Ana Exemplo" }));
    expect(
      await screen.findByText("Este cadastro está inativo. Reative-o em Pacientes antes de agendar."),
    ).toHaveAttribute("role", "alert");
    expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("Pessoa Sintética Nova");
    expect(screen.queryByRole("heading", { name: "2. Qual vacina?" })).not.toBeInTheDocument();
  });
  it("permite tentar novamente ao falhar a leitura do duplicado", async () => {
    const user = await openNew();
    await fillAdult(user);
    duplicate();
    state.patientGet.mockRejectedValueOnce(new Error("Falha sintética"));
    await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
    await user.click(await screen.findByRole("button", { name: "Agendar para esta pessoa: Ana Exemplo" }));
    expect(await screen.findByText("Não foi possível carregar os dados.")).toBeVisible();
    expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("Pessoa Sintética Nova");
    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await screen.findByRole("heading", { name: "2. Qual vacina?" });
    expect(state.patientGet).toHaveBeenCalledTimes(2);
    expect(state.patientCreate).not.toHaveBeenCalled();
  });
  it("mantém a confirmação de outra pessoa e os ids reconhecidos", async () => {
    const user = await openNew();
    await fillAdult(user);
    duplicate();
    await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
    await user.click(await screen.findByRole("button", { name: "É outra pessoa, cadastrar mesmo assim" }));
    await screen.findByRole("heading", { name: "2. Qual vacina?" });
    expect(state.patientCreate).toHaveBeenCalledWith(
      expect.objectContaining({ acknowledgedDuplicateIds: [db.patients[0]!.id] }),
    );
  });
  it("cadastra dentro do encaixe e entra na fila com a pessoa criada", async () => {
    const user = await openFitIn();
    const dialog = within(screen.getByRole("dialog", { name: "Encaixe na unidade ativa" }));
    expect(dialog.getByRole("heading", { name: "Cadastro novo" })).toHaveFocus();
    await user.type(dialog.getByLabelText(/^Nome civil/), "Pessoa do Encaixe Sintética");
    await fillAdult(user);
    await user.click(dialog.getByRole("button", { name: "Cadastrar pessoa" }));
    expect(
      await dialog.findByText("Cadastro criado. Pessoa escolhida para o agendamento: Pessoa do Encaixe Sintética."),
    ).toHaveAttribute("role", "status");
    await user.click(await dialog.findByRole("button", { name: /Adicionar Vacina de demonstração.*A vender/ }));
    await user.click(dialog.getByRole("button", { name: "Entrar na fila" }));
    await screen.findByText("Pessoa do Encaixe Sintética entrou na fila");
    expect(state.fitIn).toHaveBeenCalledWith(
      expect.objectContaining({ patientId: db.patients.find((p) => p.name === "Pessoa do Encaixe Sintética")!.id }),
    );
    expect(state.push).not.toHaveBeenCalled();
  });
  it("abre duplicidade sobre o encaixe, contém o foco e devolve ao formulário ao fechar", async () => {
    const user = await openFitIn();
    await user.type(screen.getByLabelText(/^Nome civil/), "Pessoa Sintética Nova");
    await fillAdult(user);
    duplicate();
    const submit = screen.getByRole("button", { name: "Cadastrar pessoa" });
    await user.click(submit);
    const duplicateDialog = await screen.findByRole("dialog", { name: "Provável duplicidade" });
    expect(duplicateDialog).toContainElement(document.activeElement as HTMLElement);
    for (let i = 0; i < 6; i++) {
      await user.tab();
      expect(duplicateDialog).toContainElement(document.activeElement as HTMLElement);
    }
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Provável duplicidade" })).not.toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "Encaixe na unidade ativa" })).toBeVisible();
    expect(submit).toHaveFocus();
    expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("Pessoa Sintética Nova");
  });
});
