import { selectRecordAction } from "../components/record-action-test-utils";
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
  query: "",
  list: vi.fn(),
  create: vi.fn(),
  cancel: vi.fn(),
  record: vi.fn(),
  getVaccine: vi.fn(),
  nextDoses: vi.fn<(q: C.AppointmentNextDosesQuery) => Promise<C.AppointmentNextDoses>>(),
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
        nextDoses: (q: C.AppointmentNextDosesQuery) => state.nextDoses(q) ?? api.nextDoses(q),
        list: (q: C.AppointmentListQuery) => {
          state.list(q);
          return api.list(q);
        },
        cancel: (id: string, v: C.AppointmentCancelRequest) => {
          state.cancel(id, v);
          return api.cancel(id, v);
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
    get: async (id: string) => ({
      id,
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
    }),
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
  state.query = "";
  state.nextDoses.mockReset();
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
    await userEvent.click((await screen.findAllByRole("button", { name: /^Ações:/ }))[0]!);
    expect(screen.getByRole("menuitem", { name: "Alterar" })).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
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
    expect(await screen.findByText("Pelo cartão: a partir de 26/11/2026")).toBeVisible();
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
  it("Recepção agenda vacina a vender com sugestão, encaixe, dia fechado e avisos", async () => {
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
      await screen.findByRole("button", { name: /Adicionar Vacina de demonstração · R\$ 150,00 · A vender/ }),
    );
    expect(await screen.findByText("Pelo cartão: a partir de 26/11/2026")).toBeVisible();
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
    expect(state.getVaccine).not.toHaveBeenCalled();
    expect(state.create).toHaveBeenCalledWith(
      expect.objectContaining({ overbookReason: "travel", items: [{ vaccineId: db.vaccines[0]!.id }] }),
    );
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
    expect(await screen.findByText("Pelo cartão: a partir de 26/11/2026")).toBeVisible();
    await user.click(screen.getByRole("button", { name: /Adicionar Vacina anual.*A vender/ }));
    expect(screen.getByText("Pelo cartão: já pode tomar")).toBeVisible();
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
    expect(screen.queryByText(/Pelo cartão:/)).not.toBeInTheDocument();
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
    expect(await screen.findByText("Pelo cartão: a partir de 26/11/2026")).toBeVisible();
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
    expect(screen.getByRole("button", { name: "Alterar" })).toHaveAttribute("aria-disabled", "true");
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
  await screen.findByRole("link", { name: "11:00 · Ana Exemplo" });
  expect(screen.queryByText(`Coberto pelo pacote · ${coverage.packageName}`) !== null).toBe(covered);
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
