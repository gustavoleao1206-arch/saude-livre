import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps, ReactNode } from "react";
import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import { createAppointmentsMock, makeAppointmentsStore } from "@/mocks/appointments/data";
import { SessionProvider } from "@/lib/session/session-provider";
import { AgendaPage } from "@/features/appointments/list";
import { DashboardMonthCalendar } from "@/features/dashboard/month-calendar";
import { validCalendarDate } from "@/features/appointments/calendar/month-view";

const mocks = vi.hoisted(() => ({
  query: "",
  month: vi.fn(),
  list: vi.fn(),
  followUp: vi.fn(),
  schedule: vi.fn(),
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(mocks.query),
  useRouter: () => ({ push: mocks.push, refresh: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: ComponentProps<"a">) => (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        event.preventDefault();
        mocks.push(href);
        mocks.query = href?.split("?")[1] ?? "";
      }}
    >
      {children}
    </a>
  ),
}));
vi.mock("@/features/appointments/calendar-data", async (original) => ({
  ...(await original<object>()),
  createAppointmentCalendarData: () => ({ month: mocks.month }),
}));
vi.mock("@/features/appointments/data", () => ({
  createAppointmentsData: () => ({ list: mocks.list, followUp: mocks.followUp, schedule: mocks.schedule }),
}));
const session = getMockSession("admin");
const calendar: C.AppointmentCalendar = {
  unitId: session.activeUnitId,
  timezone: "America/Maceio",
  days: [{ date: "2026-12-03", active: 4, byStatus: { scheduled: 3, confirmed: 1 } }],
};
function tree(node: ReactNode, context = session) {
  return <SessionProvider session={context}>{node}</SessionProvider>;
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-02T15:00:00Z"));
  mocks.query = "visao=mes";
  mocks.month.mockReset().mockResolvedValue(calendar);
  mocks.followUp.mockResolvedValue({ items: [] });
  const db = makeAppointmentsStore(session);
  const api = createAppointmentsMock(session, db);
  await api.create({
    unitId: session.activeUnitId,
    patientId: db.patients[0]!.id,
    startsAt: "2026-12-03T14:00:00Z",
    items: [{ vaccineId: db.vaccines[0]!.id }],
  });
  mocks.list.mockReset().mockImplementation((query: C.AppointmentListQuery) => api.list(query));
  mocks.schedule.mockImplementation(() => api.schedule(session.activeUnitId));
});
afterEach(() => vi.useRealTimers());

it("mês consulta somente contagens; navega meses e abre a semana do dia escolhido", async () => {
  const user = userEvent.setup();
  const view = render(tree(<AgendaPage />));
  const day = await screen.findByRole("link", { name: "03/12/2026 · 4 horários ativos" });
  expect(mocks.month).toHaveBeenCalledWith({ unitId: session.activeUnitId, from: "2026-11-29", to: "2027-01-02" });
  expect(mocks.list).not.toHaveBeenCalled();
  expect(view.container).not.toHaveTextContent("Ana Exemplo");
  expect(view.container).not.toHaveTextContent("Vacina de demonstração");
  expect(screen.getByRole("link", { name: "Mês" })).toHaveAttribute("aria-current", "page");
  await user.click(screen.getByRole("button", { name: "Próximo mês" }));
  await screen.findByRole("heading", { name: "janeiro de 2027" });
  await waitFor(() =>
    expect(mocks.month).toHaveBeenLastCalledWith({
      unitId: session.activeUnitId,
      from: "2026-12-27",
      to: "2027-02-06",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Mês anterior" }));
  await user.click(await screen.findByRole("link", { name: day.getAttribute("aria-label")! }));
  expect(mocks.push).toHaveBeenLastCalledWith("/agendamentos?visao=semana&data=2026-12-03");
  view.rerender(tree(<AgendaPage />));
  expect(await screen.findByRole("link", { name: "11:00 · Ana Exemplo" })).toBeVisible();
  expect(mocks.list).toHaveBeenLastCalledWith({ unitId: session.activeUnitId, from: "2026-11-29", to: "2026-12-05" });
});

it("semana de domingo a sábado mostra nomes, abre detalhe e navega em sete dias", async () => {
  mocks.query = "visao=semana&data=2026-12-03";
  const user = userEvent.setup();
  render(tree(<AgendaPage />));
  const appointment = await screen.findByRole("link", { name: "11:00 · Ana Exemplo" });
  const href = appointment.getAttribute("href");
  expect(href).toMatch(/^\/agendamentos\/[\w-]+$/);
  await user.click(appointment);
  expect(mocks.push).toHaveBeenCalledWith(href);
  expect(screen.getAllByRole("region").map((node) => node.getAttribute("aria-label"))).toEqual([
    "29/11/2026",
    "30/11/2026",
    "01/12/2026",
    "02/12/2026",
    "03/12/2026",
    "04/12/2026",
    "05/12/2026",
  ]);
  await user.click(screen.getByRole("button", { name: "Próxima semana" }));
  await waitFor(() =>
    expect(mocks.list).toHaveBeenLastCalledWith({ unitId: session.activeUnitId, from: "2026-12-06", to: "2026-12-12" }),
  );
  expect(await screen.findAllByText("Nenhum agendamento")).toHaveLength(7);
  await user.click(screen.getByRole("button", { name: "Semana anterior" }));
  expect(await screen.findByRole("link", { name: "11:00 · Ana Exemplo" })).toBeVisible();
});

it("grade tem rótulos completos, hoje textual e navegação por Tab, setas, Home e End", async () => {
  const user = userEvent.setup();
  render(tree(<AgendaPage />));
  const grid = await screen.findByRole("list", { name: "Calendário de dezembro de 2026" });
  const links = within(grid).getAllByRole("link");
  links[0]!.focus();
  await user.keyboard("{ArrowRight}");
  expect(links[1]).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(links[8]).toHaveFocus();
  await user.keyboard("{Home}");
  expect(links[7]).toHaveFocus();
  await user.keyboard("{End}");
  expect(links[13]).toHaveFocus();
  await user.tab();
  expect(links[14]).toHaveFocus();
  expect(screen.getByRole("link", { name: "02/12/2026 · Hoje · 0 horários ativos" })).toHaveAttribute(
    "aria-current",
    "date",
  );
  await user.keyboard("{Enter}");
  expect(mocks.push).toHaveBeenCalledWith("/agendamentos?visao=semana&data=2026-12-13");
});

it("Dashboard exibe Agenda do mês sem nomes nem vacinas e exige leitura na unidade ativa", async () => {
  const view = render(tree(<DashboardMonthCalendar />));
  expect(await screen.findByRole("link", { name: "03/12/2026 · 4 horários ativos" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Agenda do mês" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Abrir a agenda" })).toHaveAttribute("href", "/agendamentos?visao=mes");
  expect(mocks.list).not.toHaveBeenCalled();
  expect(view.container).not.toHaveTextContent("Ana Exemplo");
  expect(view.container).not.toHaveTextContent("Vacina de demonstração");
  view.unmount();
  mocks.month.mockClear();
  render(tree(<DashboardMonthCalendar />, { ...session, permissions: [] }));
  expect(screen.queryByRole("heading", { name: "Agenda do mês" })).not.toBeInTheDocument();
  expect(mocks.month).not.toHaveBeenCalled();
});

it.each(["mes", "semana"])("%s apresenta carregamento, erro, nova tentativa e vazio", async (view) => {
  mocks.query = `visao=${view}`;
  const request = view === "mes" ? mocks.month : mocks.list;
  request.mockRejectedValueOnce(new Error("Falha fictícia"));
  render(tree(<AgendaPage />));
  expect(screen.getByRole("status")).toHaveTextContent("Carregando");
  const retry = await screen.findByRole("button", { name: "Tentar de novo" });
  request.mockResolvedValue(view === "mes" ? { ...calendar, days: [] } : { items: [], timezone: "America/Maceio" });
  await userEvent.click(retry);
  expect((await screen.findAllByText("Nenhum agendamento")).length).toBeGreaterThan(0);
});

it("não expõe acesso administrativo sem permissão e rejeita datas malformadas", async () => {
  mocks.query = "visao=mes&data=2026-02-31";
  render(tree(<AgendaPage />, { ...session, permissions: ["appointments.read"], networkPermissions: [] }));
  expect(await screen.findByRole("heading", { name: "dezembro de 2026" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Calendários assinados" })).not.toBeInTheDocument();
  expect(validCalendarDate("2026-02-31")).toBe(false);
  expect(validCalendarDate("2028-02-29")).toBe(true);
});
