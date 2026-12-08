import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { getMockSession } from "@/mocks/session";
import {
  createAppointmentsMock,
  makeAppointmentsStore,
  appointmentMockId,
  type AppointmentsStore,
} from "@/mocks/appointments/data";
import { SessionProvider } from "@/lib/session/session-provider";
import { AgendaPage } from "@/features/appointments/list";
import { DashboardMonthCalendar } from "@/features/dashboard/month-calendar";
import { installBrowserMocks } from "../../browser-mocks";
const state = vi.hoisted(() => ({
  db: undefined as AppointmentsStore | undefined,
  query: "",
  agenda: vi.fn(),
  queue: vi.fn(),
  reschedule: vi.fn(),
  month: vi.fn(),
  get: vi.fn(),
  complete: vi.fn(),
  gate: undefined as Promise<void> | undefined,
  detailGate: undefined as Promise<void> | undefined,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(state.query),
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("@/features/appointments/data", async () => ({
  createAppointmentsData: (s: C.SessionContext) => {
    const api = createAppointmentsMock(s, state.db);
    return {
      ...api,
      get: async (id: string) => {
        state.get(id);
        if (state.detailGate) await state.detailGate;
        return api.get(id);
      },
      complete: (id: string, q: C.AppointmentVersionRequest) => {
        state.complete(id, q);
        return api.complete(id, q);
      },
      agenda: async (q: C.AgendaQuery) => {
        state.agenda(q);
        if (state.gate) await state.gate;
        return api.agenda(q);
      },
      queue: (q: C.AppointmentQueueQuery) => {
        state.queue(q);
        return api.queue(q);
      },
      reschedule: (id: string, q: C.AppointmentRescheduleRequest) => {
        state.reschedule(id, q);
        return api.reschedule(id, q);
      },
    };
  },
}));
vi.mock("@/features/appointments/calendar-data", async (original) => ({
  ...(await original<object>()),
  createAppointmentCalendarData: () => ({ month: state.month }),
}));
const session = getMockSession("admin");
const api = () => createAppointmentsMock(session, state.db);
function mount(s = session) {
  return render(
    <SessionProvider session={s}>
      <AgendaPage />
    </SessionProvider>,
  );
}
async function seed(time = "11:00", patient = 0) {
  return api().create({
    unitId: session.activeUnitId!,
    patientId: state.db!.patients[patient]!.id,
    startsAt: C.instantOf("2026-11-24", time, "America/Maceio").toISOString(),
    items: [{ vaccineId: state.db!.vaccines[0]!.id }],
  });
}
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-24T13:00:00Z"));
  vi.clearAllMocks();
  localStorage.clear();
  state.query = "";
  state.gate = undefined;
  state.detailGate = undefined;
  state.db = makeAppointmentsStore(session);
  state.db.patients.push({ ...state.db.patients[0]!, id: appointmentMockId(80), name: "Bia Exemplo" });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});
afterEach(() => {
  vi.useRealTimers();
});
it("oferece cinco visões, semana de segunda a domingo e mês com 42 dias sem horários", async () => {
  await seed();
  const user = userEvent.setup();
  mount();
  expect(await screen.findByRole("button", { name: "Ana Exemplo · 11:00 · Agendado" })).toBeVisible();
  expect(state.agenda).toHaveBeenCalledWith({ unitId: session.activeUnitId, from: "2026-11-23", to: "2026-11-29" });
  expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Dia", "Semana", "Mês", "Lista", "Fila"]);
  await user.click(screen.getByRole("tab", { name: "Dia" }));
  await screen.findByRole("region", { name: "Grade do dia" });
  await user.click(screen.getByRole("tab", { name: "Lista" }));
  await screen.findByLabelText("Ver a semana");
  expect(screen.getByRole("columnheader", { name: "Pessoa" })).toBeInTheDocument();
  await user.click(screen.getByRole("tab", { name: "Fila" }));
  await screen.findByRole("region", { name: "Fila de hoje" });
  expect(state.queue).toHaveBeenCalledWith({ unitId: session.activeUnitId });
  await user.click(screen.getByRole("tab", { name: "Mês" }));
  const month = await screen.findByRole("region", { name: "Calendário do mês" });
  expect(within(month).getAllByRole("button")).toHaveLength(42);
  expect(within(month).queryByText("11:00")).not.toBeInTheDocument();
  const result = await api().agenda({ unitId: session.activeUnitId!, from: "2026-10-26", to: "2026-12-06" });
  expect(result.days.every((d) => d.slots === null)).toBe(true);
  expect(state.agenda).toHaveBeenCalledWith({ unitId: session.activeUnitId, from: "2026-10-26", to: "2026-12-06" });
  await user.click(within(month).getByRole("button", { name: "Abrir dia 29/11/2026" }));
  await screen.findByRole("region", { name: "Grade do dia" });
  expect(await screen.findByText("Domingo: unidade fechada")).toBeVisible();
});
it("explica feriado de Maceió com escopo e lei e marca os dias fechados no minicalendário", async () => {
  state.query = "data=2026-12-08";
  localStorage.setItem("sl:agenda:view", "day");
  mount();
  expect((await screen.findAllByText(/Feriado: Nossa Senhora da Conceição/)).length).toBeGreaterThan(0);
  const mini = screen.getByRole("region", { name: "Minicalendário" });
  expect(within(mini).getByRole("button", { name: /08\/12\/2026 · Feriado/ })).toHaveAttribute(
    "title",
    expect.stringContaining("Nossa Senhora"),
  );
  expect(screen.getAllByText(/1.391\/1967/).length).toBeGreaterThan(0);
});
it("indicadores filtram por situação e tipo e o segundo clique remove o filtro", async () => {
  await seed();
  const b = await seed("11:30", 1);
  await api().checkIn(b.id, { version: 1 });
  const user = userEvent.setup();
  mount();
  const stats = await screen.findByRole("region", { name: "Indicadores do dia" });
  await user.click(within(stats).getByRole("button", { name: /Aguardando atendimento/ }));
  expect(screen.queryByRole("button", { name: "Ana Exemplo · 11:00 · Agendado" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Remover filtro: Aguardando atendimento/ })).toBeVisible();
  await user.click(within(stats).getByRole("button", { name: /Aguardando atendimento/ }));
  expect(screen.getByRole("button", { name: "Ana Exemplo · 11:00 · Agendado" })).toBeVisible();
  await user.click(within(stats).getByRole("button", { name: /Demanda espontânea/ }));
  expect(screen.queryByRole("button", { name: "Ana Exemplo · 11:00 · Agendado" })).not.toBeInTheDocument();
});
it("guarda só a visão escolhida e restaura a preferência", async () => {
  const user = userEvent.setup();
  const view = mount();
  await screen.findByRole("region", { name: "Grade da semana" });
  await user.click(screen.getByRole("tab", { name: "Lista" }));
  await screen.findByLabelText("Ver a semana");
  expect(Object.keys(localStorage)).toEqual(["sl:agenda:view"]);
  expect(localStorage.getItem("sl:agenda:view")).toBe("list");
  view.unmount();
  mount();
  expect(await screen.findByLabelText("Ver a semana")).toBeVisible();
});
it("sem preferência inicia no dia em 375px e contém as áreas largas", async () => {
  const original = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 375 });
  const view = mount();
  const grid = await screen.findByRole("region", { name: "Grade do dia" });
  expect(grid).toHaveClass("overflow-x-auto");
  expect(screen.getByRole("region", { name: "Indicadores do dia" })).toHaveClass("overflow-x-auto");
  view.unmount();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: original });
});
it("atualiza aos 20s só com aba visível, volta à aba e não sobrepõe ciclos", async () => {
  vi.useFakeTimers();
  mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  const initial = state.agenda.mock.calls.length;
  expect(initial).toBe(2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(state.agenda).toHaveBeenCalledTimes(initial + 2);
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(40_000);
  });
  expect(state.agenda).toHaveBeenCalledTimes(initial + 2);
  let finish!: () => void;
  state.gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(state.agenda).toHaveBeenCalledTimes(initial + 4);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(40_000);
  });
  expect(state.agenda).toHaveBeenCalledTimes(initial + 4);
  expect(screen.getByRole("region", { name: "Grade da semana" })).toBeInTheDocument();
  state.gate = undefined;
  await act(async () => finish());
  expect(state.agenda).toHaveBeenCalledTimes(initial + 4);
});
it("mostra próximo horário e link startsAt; lotados nunca têm espaço Livre", async () => {
  state.db!.schedules[0]!.capacityPerSlot = 1;
  const a = await seed();
  const user = userEvent.setup();
  localStorage.setItem("sl:agenda:view", "day");
  mount();
  await screen.findByRole("region", { name: "Grade do dia" });
  expect(screen.queryByRole("link", { name: /Livre · 24\/11\/2026 às 11:00/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Próximo horário disponível" }));
  const dialog = within(screen.getByRole("dialog"));
  const links = await dialog.findAllByRole("link", { name: /Agendar neste horário/ });
  expect(links[0]).toHaveAttribute("href", expect.stringContaining("startsAt="));
  expect(links[0]?.getAttribute("href")).not.toContain(a.patient.id);
});
it("arrasta somente cartão elegível e confirma a remarcação usando a versão", async () => {
  const a = await seed();
  localStorage.setItem("sl:agenda:view", "day");
  const user = userEvent.setup();
  const view = mount();
  const card = await screen.findByRole("button", { name: "Ana Exemplo · 11:00 · Agendado" });
  expect(card).toHaveAttribute("draggable", "true");
  fireEvent.dragStart(card, { dataTransfer: { setData: vi.fn(), effectAllowed: "" } });
  const target = view.container.querySelector('[data-slot-start="2026-11-24T14:30:00.000Z"]')!;
  expect(target).not.toBeNull();
  fireEvent.dragOver(target);
  fireEvent.drop(target);
  expect(screen.getByRole("dialog")).toHaveAccessibleName("Remarcar Ana Exemplo para 24/11 às 11:30?");
  expect(state.reschedule).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Confirmar remarcação" }));
  await screen.findByText("Agendamento remarcado");
  expect(state.reschedule).toHaveBeenCalledWith(a.id, { version: 1, startsAt: "2026-11-24T14:30:00.000Z" });
});
it("remarca pelo painel com SlotPicker sem precisar arrastar", async () => {
  await seed();
  localStorage.setItem("sl:agenda:view", "day");
  const user = userEvent.setup();
  mount();
  await user.click(await screen.findByRole("button", { name: "Ana Exemplo · 11:00 · Agendado" }));
  await user.click(await screen.findByRole("button", { name: "Remarcar · Ana Exemplo · 11:00" }));
  const dialog = within(screen.getByRole("dialog", { name: "Remarcar agendamento" }));
  await user.click(await dialog.findByRole("button", { name: "11:30 · 3 de 3 livres" }));
  await user.click(dialog.getByRole("button", { name: "Confirmar" }));
  await waitFor(() => expect(state.reschedule).toHaveBeenCalledTimes(1));
});
it("bloqueia Concluir enquanto o detalhe recarrega após iniciar e conclui com a versão atual", async () => {
  const a = await seed();
  await api().checkIn(a.id, { version: a.version });
  const user = userEvent.setup();
  mount();
  await user.click(await screen.findByRole("button", { name: "Ana Exemplo · 11:00 · Aguardando atendimento" }));
  const start = await screen.findByRole("button", { name: "Iniciar atendimento · Ana Exemplo · 11:00" });
  const complete = screen.getByRole("button", { name: "Concluir · Ana Exemplo · 11:00" });
  let finish!: () => void;
  state.detailGate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await user.click(start);
  await waitFor(() => expect(state.get.mock.calls.length).toBeGreaterThan(1));
  expect(complete).toBeInTheDocument();
  expect(complete).toBeDisabled();
  expect(screen.getByRole("link", { name: "Ver agendamento" })).toHaveAttribute("href", `/agendamentos/${a.id}`);
  await user.click(complete);
  expect(state.complete).not.toHaveBeenCalled();
  const current = await api().get(a.id);
  expect(current.status).toBe("in_service");
  await act(async () => {
    finish();
  });
  await waitFor(() => expect(complete).toBeEnabled());
  expect(screen.getByRole("button", { name: "Concluir · Ana Exemplo · 11:00" })).toBe(complete);
  await user.click(complete);
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Concluir · Ana Exemplo · 11:00" })).not.toBeInTheDocument(),
  );
  expect(state.complete).toHaveBeenCalledExactlyOnceWith(a.id, { version: current.version });
  expect((await api().get(a.id)).status).toBe("completed");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
it.each(["Remarcar", "Saiu sem atendimento"] as const)(
  "preserva o diálogo %s quando a atualização de 20s traz outra versão",
  async (kind) => {
    const a = await seed();
    if (kind === "Saiu sem atendimento") await api().checkIn(a.id, { version: a.version });
    vi.useFakeTimers();
    mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", {
          name: `Ana Exemplo · 11:00 · ${kind === "Remarcar" ? "Agendado" : "Aguardando atendimento"}`,
        }),
      );
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: `${kind} · Ana Exemplo · 11:00` }));
    });
    const title = kind === "Remarcar" ? "Remarcar agendamento" : "Registrar saída sem atendimento";
    const dialog = screen.getByRole("dialog", { name: title });
    if (kind === "Remarcar") {
      fireEvent.click(within(dialog).getByRole("button", { name: "11:30 · 3 de 3 livres" }));
      await api().registerContact(a.id, { channel: "phone_call", outcome: "confirmed" });
    } else {
      await api().startService(a.id, { version: (await api().get(a.id)).version });
    }
    const initial = state.get.mock.calls.length;
    let finish!: () => void;
    state.detailGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(state.get.mock.calls.length).toBeGreaterThan(initial);
    expect(screen.getByRole("dialog", { name: title })).toBe(dialog);
    await act(async () => {
      finish();
    });
    expect(screen.getByRole("dialog", { name: title })).toBe(dialog);
    expect(dialog).toBeVisible();
    if (kind === "Remarcar") expect(within(dialog).getByRole("button", { name: "Confirmar" })).toBeEnabled();
  },
);
it.each(["startService", "complete"] as const)(
  "mantém o aviso 409 após outra pessoa executar %s e recarregar o painel",
  async (change) => {
    const a = await seed();
    const arrived = await api().checkIn(a.id, { version: a.version });
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Ana Exemplo · 11:00 · Aguardando atendimento" }));
    const start = await screen.findByRole("button", { name: "Iniciar atendimento · Ana Exemplo · 11:00" });
    await api()[change](a.id, { version: arrived.version });
    let finish!: () => void;
    state.detailGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const initial = state.agenda.mock.calls.length;
    await user.click(start);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(C.problemCodeInfo("resource.version_conflict").message);
    await waitFor(() => expect(state.agenda.mock.calls.length).toBeGreaterThan(initial));
    expect(screen.getByRole("button", { name: "Concluir · Ana Exemplo · 11:00" })).toBeDisabled();
    await act(async () => {
      finish();
    });
    if (change === "startService") {
      await waitFor(() => expect(screen.getByRole("button", { name: "Concluir · Ana Exemplo · 11:00" })).toBeEnabled());
    } else {
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Concluir · Ana Exemplo · 11:00" })).not.toBeInTheDocument(),
      );
    }
    expect(screen.queryByRole("button", { name: "Iniciar atendimento · Ana Exemplo · 11:00" })).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toBe(alert);
    expect(alert).toBeVisible();
    expect(alert).toHaveTextContent(C.problemCodeInfo("resource.version_conflict").message);
  },
);
it("fila respeita ordem da API, estimativas e aplicador inicia, conclui e registra saída", async () => {
  const a = await seed();
  await api().checkIn(a.id, { version: 1 });
  const b = await api().fitIn({
    unitId: session.activeUnitId!,
    patientId: state.db!.patients[1]!.id,
    mode: "walk_in",
    items: [{ vaccineId: state.db!.vaccines[0]!.id }],
  });
  localStorage.setItem("sl:agenda:view", "queue");
  const user = userEvent.setup();
  mount(getMockSession("aplicador"));
  const queue = await api().queue({ unitId: session.activeUnitId! });
  await screen.findByRole("region", { name: "Fila de hoje" });
  expect(screen.getAllByText(/Previsão:.*\(estimativa\)/)).toHaveLength(2);
  const waiting = screen.getByRole("heading", { name: "Aguardando atendimento · 2" }).parentElement!;
  const cards = within(waiting).getAllByRole("button", { name: / · .* · Aguardando atendimento/ });
  expect(cards.map((c) => c.textContent)).toEqual(queue.waiting.map((e) => expect.stringContaining(e.patient.name)));
  await user.click(screen.getByRole("button", { name: `Iniciar atendimento · ${a.patient.name} · ${a.time}` }));
  await screen.findByRole("heading", { name: "Em atendimento · 1" });
  await user.click(screen.getByRole("button", { name: `Concluir · ${a.patient.name} · ${a.time}` }));
  await screen.findByRole("heading", { name: "Concluídos e saídas · 1" });
  await user.click(screen.getByRole("button", { name: `Saiu sem atendimento · ${b.patient.name} · ${b.time}` }));
  expect((await api().get(b.id)).status).toBe("arrived");
  await user.click(screen.getByRole("button", { name: "Confirmar saída" }));
  await screen.findByRole("heading", { name: "Concluídos e saídas · 2" });
  expect((await api().get(b.id)).status).toBe("left");
});
it("caixa não consulta a agenda nem recebe botões de atendimento", () => {
  mount(getMockSession("caixa"));
  expect(screen.getByText(/Você não tem acesso/)).toBeVisible();
  expect(state.agenda).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /Iniciar atendimento|Concluir|Saiu sem/ })).not.toBeInTheDocument();
});
it("consolidado omite unitId, não oferece Livre na semana e pede unidade na fila", async () => {
  const user = userEvent.setup();
  mount();
  await screen.findByRole("region", { name: "Grade da semana" });
  const select = screen.getByLabelText("Unidade");
  await user.selectOptions(select, "");
  await waitFor(() => expect(state.agenda).toHaveBeenCalledWith({ from: "2026-11-23", to: "2026-11-29" }));
  await screen.findByRole("region", { name: "Grade da semana" });
  expect(screen.queryByRole("link", { name: /^Livre/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole("tab", { name: "Fila" }));
  expect(await screen.findByText("Escolha uma unidade para ver a fila de hoje.")).toBeVisible();
});
it("Dashboard mantém mês só com contagens e exige leitura", async () => {
  state.month.mockResolvedValue({
    unitId: session.activeUnitId,
    timezone: "America/Maceio",
    days: [{ date: "2026-11-24", active: 2, byStatus: { scheduled: 2 } }],
  });
  const view = render(
    <SessionProvider session={session}>
      <DashboardMonthCalendar />
    </SessionProvider>,
  );
  expect(await screen.findByRole("heading", { name: "Agenda do mês" })).toBeVisible();
  expect(view.container).not.toHaveTextContent("Ana Exemplo");
  view.unmount();
  state.month.mockClear();
  render(
    <SessionProvider session={{ ...session, permissions: [] }}>
      <DashboardMonthCalendar />
    </SessionProvider>,
  );
  expect(state.month).not.toHaveBeenCalled();
});
it("preserva a grade no erro de atualização e permite tentar novamente", async () => {
  await seed();
  const user = userEvent.setup();
  mount();
  await screen.findByRole("region", { name: "Grade da semana" });
  state.agenda.mockImplementationOnce(() => {
    throw new ProblemError(problemFromCode("internal_error", { detail: "Não foi possível atualizar agora" }));
  });
  await user.click(screen.getByRole("button", { name: "Atualizar" }));
  expect(await screen.findByText("Não foi possível atualizar agora")).toBeVisible();
  expect(screen.getByRole("button", { name: "Ana Exemplo · 11:00 · Agendado" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Recarregar" }));
  await waitFor(() => expect(screen.queryByText("Não foi possível atualizar agora")).not.toBeInTheDocument());
});
it.each(["appointment.slot_full", "appointment.slot_unavailable", "resource.version_conflict"] as const)(
  "falha %s ao arrastar mostra mensagem e recarrega a agenda",
  async (code) => {
    await seed();
    localStorage.setItem("sl:agenda:view", "day");
    const user = userEvent.setup();
    const view = mount();
    const card = await screen.findByRole("button", { name: "Ana Exemplo · 11:00 · Agendado" });
    const initial = state.agenda.mock.calls.length;
    state.reschedule.mockImplementationOnce(() => {
      throw new ProblemError(problemFromCode(code, { detail: "O horário mudou. Confira a agenda atualizada." }));
    });
    fireEvent.dragStart(card, { dataTransfer: { setData: vi.fn() } });
    fireEvent.drop(view.container.querySelector('[data-slot-start="2026-11-24T14:30:00.000Z"]')!);
    await user.click(screen.getByRole("button", { name: "Confirmar remarcação" }));
    expect(await screen.findByText("O horário mudou. Confira a agenda atualizada.")).toBeVisible();
    await waitFor(() => expect(state.agenda.mock.calls.length).toBeGreaterThan(initial));
    expect(
      (await api().list({ unitId: session.activeUnitId!, from: "2026-11-24", to: "2026-11-24" })).items,
    ).toHaveLength(1);
  },
);
it("teclado abre cartão e Remarcar no painel, com foco visível na grade", async () => {
  await seed();
  localStorage.setItem("sl:agenda:view", "day");
  const user = userEvent.setup();
  mount();
  const card = await screen.findByRole("button", { name: "Ana Exemplo · 11:00 · Agendado" });
  expect(card.className).toContain("focus-visible:outline");
  card.focus();
  await user.keyboard("{Enter}");
  const button = await screen.findByRole("button", { name: "Remarcar · Ana Exemplo · 11:00" });
  button.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("dialog", { name: "Remarcar agendamento" })).toBeVisible();
});
it("leitura em outras unidades respeita permissões próprias antes das permissões da rede", async () => {
  const context = {
    ...session,
    units: session.units.map((u, index) => ({ ...u, permissions: index === 1 ? [] : u.permissions })),
  };
  mount(context);
  await screen.findByRole("region", { name: "Grade da semana" });
  const options = within(screen.getByLabelText("Unidade")).getAllByRole("option");
  expect(options.map((o) => o.getAttribute("value"))).not.toContain(session.units[1]!.id);
  expect(options.map((o) => o.getAttribute("value"))).toContain(session.activeUnitId);
});
it("próximo horário informa o limite da busca quando não há vagas", async () => {
  state.db!.schedules[0]!.hours = [];
  const user = userEvent.setup();
  mount();
  await screen.findByRole("region", { name: "Grade da semana" });
  await user.click(screen.getByRole("button", { name: "Próximo horário disponível" }));
  expect(within(screen.getByRole("dialog")).getByText("Sem horário livre até 23/01/2027")).toBeVisible();
});
