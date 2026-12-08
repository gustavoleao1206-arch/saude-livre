import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import * as C from "@sl/contracts";
import { DashboardAppointments } from "@/features/dashboard/appointments";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { makeAppointmentsStore, createAppointmentsMock, type AppointmentsStore } from "@/mocks/appointments/data";
const state = vi.hoisted(() => ({
  db: undefined as AppointmentsStore | undefined,
  list: vi.fn(),
  occupancy: vi.fn<(q: C.AppointmentOccupancyQuery) => Promise<C.AppointmentOccupancy>>(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/features/appointments/data", async () => ({
  createAppointmentsData: (session: C.SessionContext) => ({
    occupancy: (q: C.AppointmentOccupancyQuery) =>
      state.occupancy(q) ?? createAppointmentsMock(session, state.db).occupancy(q),
    list: (q: C.AppointmentListQuery) => {
      state.list(q);
      return createAppointmentsMock(session, state.db).list(q);
    },
  }),
}));
const session = getMockSession("admin");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-25T01:00:00Z"));
  state.list.mockClear();
  state.occupancy.mockReset();
  state.db = makeAppointmentsStore(session);
});
afterEach(() => vi.useRealTimers());
it("consulta hoje e amanhã a sete dias no fuso da unidade, sem dados de saúde nos cartões", async () => {
  await createAppointmentsMock(session, state.db).create({
    unitId: session.activeUnitId!,
    patientId: state.db!.patients[0]!.id,
    startsAt: "2026-11-25T14:00:00Z",
    items: [{ vaccineId: state.db!.vaccines[0]!.id }],
  });
  const { container } = render(
    <SessionProvider session={session}>
      <DashboardAppointments />
    </SessionProvider>,
  );
  await waitFor(() => expect(state.list).toHaveBeenCalledTimes(2));
  expect(state.list).toHaveBeenCalledWith({ unitId: session.activeUnitId, from: "2026-11-24", to: "2026-11-24" });
  expect(state.list).toHaveBeenCalledWith({ unitId: session.activeUnitId, from: "2026-11-25", to: "2026-12-01" });
  await waitFor(() =>
    expect(
      within(screen.getByRole("heading", { name: "Próximos agendamentos" }).closest('[data-slot="card"]')!).getByRole(
        "status",
      ),
    ).toHaveTextContent("1"),
  );
  expect(container).not.toHaveTextContent("Ana Exemplo");
  expect(container).not.toHaveTextContent("Vacina de demonstração");
});
it("oculta os três cartões e não chama a fachada sem leitura", () => {
  render(
    <SessionProvider session={{ ...session, permissions: [] }}>
      <DashboardAppointments />
    </SessionProvider>,
  );
  expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  expect(state.list).not.toHaveBeenCalled();
  expect(state.occupancy).not.toHaveBeenCalled();
});

function mount(sessionContext = session) {
  return render(
    <SessionProvider session={sessionContext}>
      <DashboardAppointments />
    </SessionProvider>,
  );
}
function occupancyCard() {
  return within(
    screen.getByRole("heading", { name: "Ocupação da grade · próximos 7 dias" }).closest('[data-slot="card"]')!,
  );
}
it("mostra ocupação e confirmação do mock de hoje até +6 no fuso da unidade", async () => {
  const api = createAppointmentsMock(session, state.db);
  for (const time of ["11:00", "11:30", "12:00"]) {
    const appointment = await api.create({
      unitId: session.activeUnitId!,
      patientId: state.db!.patients[0]!.id,
      startsAt: C.instantOf("2026-11-25", time, "America/Maceio").toISOString(),
      items: [{ vaccineId: state.db!.vaccines[0]!.id }],
    });
    if (time === "11:00") await api.registerContact(appointment.id, { channel: "phone_call", outcome: "confirmed" });
  }
  mount();
  await waitFor(() => expect(occupancyCard().getByRole("status")).toHaveTextContent("1%"));
  expect(occupancyCard().getByText("3 de 300 vagas")).toBeVisible();
  expect(occupancyCard().getByText("Confirmados: 33,3%")).toBeVisible();
  expect(state.occupancy).toHaveBeenCalledExactlyOnceWith({
    unitId: session.activeUnitId,
    from: "2026-11-24",
    to: "2026-11-30",
  });
});
it("formata ocupação fracionada e não limita a taxa a 100% quando a grade diminui depois dos agendamentos", async () => {
  // (0.49.0) Ninguém agenda acima da vaga; a ocupação passa de 100% quando a grade encolhe com os horários já marcados.
  const api = createAppointmentsMock(session, state.db);
  await api.create({
    unitId: session.activeUnitId!,
    patientId: state.db!.patients[0]!.id,
    startsAt: "2026-11-25T14:00:00Z",
    items: [{ vaccineId: state.db!.vaccines[0]!.id }],
  });
  const view = mount();
  expect(await occupancyCard().findByText("0,3%")).toBeVisible();
  view.unmount();
  await api.create({
    unitId: session.activeUnitId!,
    patientId: state.db!.patients[0]!.id,
    startsAt: "2026-11-25T14:30:00Z",
    items: [{ vaccineId: state.db!.vaccines[0]!.id }],
  });
  const schedule = await api.schedule(session.activeUnitId!);
  await api.updateSchedule(session.activeUnitId!, {
    ...schedule,
    capacityPerSlot: 1,
    hours: [{ weekday: 3, start: "11:00", end: "11:30" }],
  });
  mount();
  expect(await occupancyCard().findByText("200%")).toBeVisible();
  expect(occupancyCard().getByText("2 de 1 vagas")).toBeVisible();
  expect(occupancyCard().getByText("Confirmados: 0%")).toBeVisible();
});
it("mostra travessão sem confirmação possível", async () => {
  mount();
  expect(await occupancyCard().findByText("Confirmados: —")).toBeVisible();
  expect(occupancyCard().getByText("0%")).toBeVisible();
  expect(occupancyCard().getByText("0 de 300 vagas")).toBeVisible();
});
it.each([true, false])("sem grade, configuração depende de appointments.settings (%s)", async (settings) => {
  state.db!.schedules[0]!.configured = false;
  mount({ ...session, permissions: settings ? ["appointments.read", "appointments.settings"] : ["appointments.read"] });
  expect(await occupancyCard().findByText("A unidade ainda não tem grade de agendamento")).toBeVisible();
  if (settings)
    expect(occupancyCard().getByRole("link", { name: "Grade da unidade" })).toHaveAttribute(
      "href",
      "/agendamentos/grade",
    );
  else expect(occupancyCard().queryByRole("link")).not.toBeInTheDocument();
  expect(occupancyCard().queryByText(/Confirmados:/)).not.toBeInTheDocument();
});
it("carrega e permite tentar novamente após erro da ocupação", async () => {
  const { default: userEvent } = await import("@testing-library/user-event");
  const user = userEvent.setup();
  let reject!: (reason: Error) => void;
  state.occupancy.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  mount();
  expect(occupancyCard().getByRole("status")).toHaveTextContent("Carregando…");
  reject(new Error("Falha sintética"));
  expect(await occupancyCard().findByRole("alert")).toHaveTextContent("Não foi possível carregar os dados.");
  await user.click(occupancyCard().getByRole("button", { name: "Recarregar" }));
  expect(await occupancyCard().findByText("Confirmados: —")).toBeVisible();
  expect(occupancyCard().queryByRole("alert")).not.toBeInTheDocument();
});
