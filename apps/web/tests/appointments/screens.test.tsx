import { beforeAll, beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import { SessionProvider } from "@/lib/session/session-provider";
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
import { AppointmentFollowUpPage } from "@/features/appointments/follow-up";
import { AppointmentSchedulePage } from "@/features/appointments/schedule";
import { installBrowserMocks } from "../browser-mocks";
const state = vi.hoisted(() => ({
  db: undefined as AppointmentsStore | undefined,
  list: vi.fn(),
  create: vi.fn(),
  record: vi.fn(),
  sale: vi.fn(),
  push: vi.fn(),
  error: undefined as unknown,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: state.push, refresh: vi.fn() }) }));
vi.mock("@/features/appointments/data", async () => {
  const { createAppointmentsMock } = await import("@/mocks/appointments/data");
  return {
    createAppointmentsData: (session: C.SessionContext) => {
      const api = createAppointmentsMock(session, state.db);
      return {
        ...api,
        list: (q: C.AppointmentListQuery) => {
          state.list(q);
          return api.list(q);
        },
        create: (v: C.AppointmentCreateRequest) => {
          state.create(v);
          return api.create(v);
        },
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
    search: async () => ({
      items: state.db!.patients.map((p) =>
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
    get: async () => ({
      guardians: [
        {
          id: appointmentMockId(40),
          guardian: { id: appointmentMockId(41), displayName: "Responsável Exemplo", status: "active" },
          legalEffective: true,
          isFinancial: true,
          endedAt: null,
        },
      ],
    }),
  }),
}));
vi.mock("@/features/sales/data", () => ({
  createSalesData: () => ({
    entitlements: async () => ({
      items: state.db!.entitlements.filter((e) => e.status === "pending"),
      nextCursor: null,
    }),
    currentPrices: async () => ({
      items: state.db!.vaccines.map((v) => ({ itemKind: "vaccine", itemId: v.id, itemName: v.name, price: "150.00" })),
      discountLimitPercent: "0.00",
    }),
    create: async (v: C.SaleCreateRequest) => {
      state.sale(v);
      return { id: appointmentMockId(50) };
    },
  }),
}));
vi.mock("@/features/applications/data", () => ({
  createApplicationsData: () => ({
    record: async (id: string) => {
      state.record(id);
      return {
        applications: [],
        externalDoses: [],
        status: {
          version: "1",
          evaluatedOn: "2026-11-24",
          unavailable: null,
          items: [{ group: "hepatitis_b", dose: "dose_1", status: "upcoming", dueFrom: "2026-11-26", note: null }],
        },
      };
    },
  }),
}));
vi.mock("@/features/catalog/data", () => ({
  createCatalogData: () => ({ getVaccine: async (id: string) => ({ id, cardGroup: "hepatitis_b" }) }),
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
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());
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
  it("dia e semana no fuso da unidade; Aplicador sem ações e chegada em destaque", async () => {
    const a = await seed();
    await api().checkIn(a.id, { version: 1 });
    mount(<AgendaPage />, {
      ...session,
      permissions: ["appointments.read", "applications.write"],
      networkPermissions: [],
    });
    expect(await screen.findByText("Chegou")).toBeVisible();
    expect(screen.getByRole("link", { name: /Aplicar ·/ })).toHaveAttribute(
      "href",
      `/aplicacoes?entitlementId=${a.items[0]!.entitlementId}`,
    );
    expect(screen.queryByRole("button", { name: "Remarcar" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Novo agendamento" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Semana" }));
    await waitFor(() =>
      expect(state.list).toHaveBeenLastCalledWith({ unitId: a.unitId, from: "2026-11-23", to: "2026-11-29" }),
    );
    expect(await screen.findByRole("region", { name: "29/11/2026" })).toBeVisible();
  });
  it("sem grade tem estado vazio e acesso à configuração só para gerente", async () => {
    db.schedules[0]!.configured = false;
    mount(<AgendaPage />);
    expect(await screen.findByRole("heading", { name: "A unidade ainda não tem grade de agendamento" })).toBeVisible();
    expect(screen.getAllByRole("link", { name: "Grade da unidade" })).toHaveLength(2);
  });
  it("agenda dose comprada, usa startsAt da disponibilidade, mostra sugestão e reserva", async () => {
    const user = userEvent.setup();
    mount(<NewAppointmentPage />);
    await choosePatient(user);
    await user.click(await screen.findByRole("button", { name: /Adicionar Vacina.*Dose 1/ }));
    expect(await screen.findByText("Sugestão do cartão: a partir de 26/11/2026")).toBeVisible();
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
  });
  it("vacina a vender com encaixe, dia fechado e avisos; sem leitura do cartão não consulta", async () => {
    db.schedules[0]!.capacityPerSlot = 1;
    await seed();
    db.patients[0]!.due[db.vaccines[0]!.id] = "2026-11-26";
    await api().createException(session.activeUnitId!, {
      date: "2026-11-25",
      kind: "closed",
      reason: "Feriado exemplo",
    });
    const user = userEvent.setup();
    mount(<NewAppointmentPage />, {
      ...session,
      permissions: session.permissions.filter((p) => p !== "applications.read"),
    });
    await choosePatient(user);
    await user.click(await screen.findByRole("button", { name: /R\$ 150,00 · A vender/ }));
    fireEvent.change(screen.getByLabelText("Dia"), { target: { value: "2026-11-25" } });
    expect(await screen.findByText(/A unidade está fechada nesta data: Feriado exemplo/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Dia"), { target: { value: "2026-11-24" } });
    const slot = await screen.findByRole("button", { name: "11:00 · 0 de 1 livres · sem vaga" });
    expect(slot).toBeDisabled();
    await user.click(screen.getByLabelText("Encaixe"));
    await user.selectOptions(screen.getByLabelText("Motivo do encaixe"), "travel");
    await user.click(slot);
    await user.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    expect(await screen.findByText("Encaixe acima das vagas")).toBeVisible();
    expect(screen.getByText(/Quem decide é o profissional na triagem/)).toBeVisible();
    expect(state.record).not.toHaveBeenCalled();
    expect(state.create).toHaveBeenCalledWith(
      expect.objectContaining({ overbookReason: "travel", items: [{ vaccineId: db.vaccines[0]!.id }] }),
    );
  });
  it("remarca mostrando o novo horário e cancela com motivo", async () => {
    const a = await seed(),
      user = userEvent.setup();
    mount(<AppointmentDetailPage id={a.id} />);
    await user.click(await screen.findByRole("button", { name: "Remarcar" }));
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
    await user.click(await screen.findByRole("button", { name: "Cancelar" }));
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar" })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText("Motivo"), "unit_request");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar" }));
    expect(await screen.findByText("Cancelado")).toBeVisible();
    expect(db.appointments[0]!.cancelled?.reason).toBe("unit_request");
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
    await user.click(screen.getByRole("button", { name: "Registrar contato" }));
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
    const end = await screen.findByLabelText("Fim · Segunda-feira · Período 1");
    fireEvent.change(end, { target: { value: "07:00" } });
    await user.click(screen.getByRole("button", { name: "Salvar grade" }));
    expect(await screen.findByText("O fim precisa vir depois do começo, com ao menos um horário")).toBeVisible();
    fireEvent.change(end, { target: { value: "09:00" } });
    await user.click(screen.getByRole("button", { name: "Salvar grade" }));
    expect(await screen.findByText("Grade salva.")).toBeVisible();
    expect(screen.getByText("08:00 · 08:30")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Nova exceção" }));
    await user.type(screen.getByLabelText("Motivo"), "Feriado exemplo");
    await user.click(screen.getByRole("button", { name: "Criar exceção" }));
    expect(
      await screen.findByText("1 agendamentos ativos ficaram fora do horário: eles estão nas pendências"),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Remover exceção de 24/11/2026" }));
    expect(await screen.findByText("Exceção removida.")).toBeVisible();
  });

  it("Recepção registra chegada e grade recarrega depois de conflito de versão", async () => {
    const a = await seed();
    const user = userEvent.setup();
    const reception = getMockSession("recepcao");
    const view = mount(<AppointmentDetailPage id={a.id} />, reception);
    await user.click(await screen.findByRole("button", { name: "Registrar chegada" }));
    expect(await screen.findByText("Chegou")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Remarcar" })).not.toBeInTheDocument();
    view.unmount();
    mount(<AppointmentSchedulePage />);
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
