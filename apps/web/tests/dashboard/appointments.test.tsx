import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import * as C from "@sl/contracts";
import { DashboardAppointments } from "@/features/dashboard/appointments";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { makeAppointmentsStore, createAppointmentsMock, type AppointmentsStore } from "@/mocks/appointments/data";
const state = vi.hoisted(() => ({ db: undefined as AppointmentsStore | undefined, list: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/features/appointments/data", async () => ({
  createAppointmentsData: (session: C.SessionContext) => ({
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
it("oculta ambos os cartões e não chama a fachada sem leitura", () => {
  render(
    <SessionProvider session={{ ...session, permissions: [] }}>
      <DashboardAppointments />
    </SessionProvider>,
  );
  expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  expect(state.list).not.toHaveBeenCalled();
});
