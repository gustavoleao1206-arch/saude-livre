// M07c (ADR-0044, contratos 0.49.0): o mock da agenda segue as regras da API — agenda automática pelo padrão da rede,
// domingo e feriado fechados, encaixe nos três modos, fila de atendimento, próximo horário e "voltar ao padrão".
import { beforeEach, describe, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { getMockSession, type MockProfile } from "@/mocks/session";
import {
  appointmentMockId,
  createAppointmentsMock,
  makeAppointmentsStore,
  type AppointmentsStore,
} from "@/mocks/appointments/data";
import { resetCommerceStore } from "@/mocks/commerce/store";

const TZ = "America/Maceio";
const admin = getMockSession("admin");
const unitId = admin.activeUnitId!;
const at = (date: string, time: string) => C.instantOf(date, time, TZ);
let now: Date;
let db: AppointmentsStore;
const api = (profile: MockProfile = "admin") => createAppointmentsMock(getMockSession(profile), db);
const person = (n: number, name: string) => ({ ...db.patients[0]!, id: appointmentMockId(n), name, due: {} });
const ana = () => db.patients[0]!.id;
const dose = () => [{ vaccineId: db.vaccines[0]!.id }];

beforeEach(() => {
  resetCommerceStore();
  now = at("2026-11-24", "10:00"); // terça-feira, 10h em Maceió
  db = makeAppointmentsStore(admin, () => now);
  db.schedules = []; // sem grade própria: vale o horário padrão da rede
  db.patients.push(person(50, "Bia Exemplo"), person(51, "Caio Exemplo"), person(52, "Duda Exemplo"));
});

describe("Agenda automática (M07c)", () => {
  it("monta a semana pelo padrão da rede, fecha domingo e feriado e não traz horários no mês", async () => {
    const week = await api().agenda({ unitId, from: "2026-11-23", to: "2026-11-29" });
    expect(C.AgendaSchema.safeParse(week).success).toBe(true);
    expect(week.units).toEqual([
      expect.objectContaining({ id: unitId, scheduleSource: "network", slotMinutes: 30, capacityPerSlot: 1 }),
    ]);
    expect(week.days.map((d) => d.capacity)).toEqual([20, 20, 20, 20, 20, 8, 0]);
    expect(week.days.reduce((n, d) => n + d.capacity, 0)).toBe(108);
    expect(week.days.at(-1)).toMatchObject({ closedReason: "sunday", holiday: null, slots: [] });
    // Segunda já passou; terça às 10h ainda tem 10h30 a 17h30.
    expect(week.days.slice(0, 2).map((d) => d.available)).toEqual([0, 15]);
    expect(week.days[1]!.slots!.map((s) => s.time)).toEqual(
      C.slotTimesOf(C.NETWORK_DEFAULT_SCHEDULE, "2026-11-24", null),
    );

    const holiday = await api().agenda({ from: "2026-12-07", to: "2026-12-08" });
    expect(holiday.units.map((u) => u.name)).toEqual(
      [...admin.units].map((u) => u.name).sort((a, b) => a.localeCompare(b, "pt-BR")),
    );
    const day = (city: string) =>
      holiday.days.find((d) => d.date === "2026-12-08" && d.unitId === admin.units.find((u) => u.city === city)!.id)!;
    expect(day("Maceió")).toMatchObject({
      closedReason: "holiday",
      capacity: 0,
      holiday: { name: "Nossa Senhora da Conceição", scope: "municipal", source: expect.stringContaining("Maceió") },
    });
    expect(day("Arapiraca")).toMatchObject({ closedReason: null, capacity: 20, holiday: null });

    const month = await api().agenda({ unitId, from: "2026-11-01", to: "2026-12-12" });
    expect(month.days).toHaveLength(42);
    expect(month.days.every((d) => d.slots === null)).toBe(true);
    await expect(api().agenda({ unitId, from: "2026-11-01", to: "2026-12-13" })).rejects.toMatchObject({
      code: "validation_failed",
    });
    const gerente = await api("gerente").agenda({ from: "2026-11-24", to: "2026-11-24" });
    expect(gerente.units.map((u) => u.id)).toEqual([unitId]);
  });

  it("encaixa nos três modos, ordena a fila e anda com o atendimento", async () => {
    const scheduled = await api().create({
      unitId,
      patientId: ana(),
      startsAt: at("2026-11-24", "10:30").toISOString(),
      items: dose(),
    });
    now = at("2026-11-24", "10:40");
    await api().checkIn(scheduled.id, { version: 1 });
    const slot = await api().fitIn({ unitId, patientId: appointmentMockId(50), mode: "slot", items: dose() });
    expect(slot).toMatchObject({ kind: "fit_in", slotted: true, time: "11:00", status: "arrived", authorizedBy: null });
    await expect(
      api("recepcao").fitIn({
        unitId,
        patientId: appointmentMockId(51),
        mode: "extra",
        reason: "travel",
        items: dose(),
      }),
    ).rejects.toMatchObject({ code: "access.forbidden" });
    const extra = await api().fitIn({
      unitId,
      patientId: appointmentMockId(51),
      mode: "extra",
      reason: "travel",
      items: dose(),
    });
    expect(extra).toMatchObject({
      kind: "fit_in",
      slotted: false,
      overbookReason: "travel",
      authorizedBy: { name: admin.user.name },
    });
    expect(extra.warnings.map((w) => w.kind)).toEqual(["overbooked"]);
    const walkIn = await api("recepcao").fitIn({
      unitId,
      patientId: appointmentMockId(52),
      mode: "walk_in",
      items: dose(),
    });
    expect(walkIn).toMatchObject({ kind: "walk_in", slotted: false, status: "arrived" });
    await expect(
      api().fitIn({ unitId, patientId: appointmentMockId(50), mode: "walk_in", items: dose() }),
    ).rejects.toMatchObject({ code: "appointment.patient_conflict" });

    const queue = await api("aplicador").queue({ unitId });
    expect(C.AppointmentQueueSchema.safeParse(queue).success).toBe(true);
    // Quem marcou às 10h30 e chegou às 10h40 vem antes de quem chegou junto sem horário; o encaixe das 11h, depois.
    expect(queue.waiting.map((e) => e.patient.name)).toEqual([
      "Ana Exemplo",
      "Caio Exemplo",
      "Duda Exemplo",
      "Bia Exemplo",
    ]);
    expect(queue.waiting.map((e) => e.position)).toEqual([1, 2, 3, 4]);
    expect(queue.waiting.map((e) => (Date.parse(e.estimatedStartAt!) - now.getTime()) / 60000)).toEqual([
      0, 15, 30, 45,
    ]);
    expect(queue.summary).toMatchObject({ waiting: 4, fitInsWaiting: 3, avgServiceMinutes: 15 });
    expect(JSON.stringify(queue)).not.toContain("+5582");

    const started = await api("aplicador").startService(scheduled.id, { version: 2 });
    expect(started).toMatchObject({
      status: "in_service",
      serviceStarted: { name: getMockSession("aplicador").user.name },
    });
    await expect(api().cancel(slot.id, { version: 1, reason: "other" })).rejects.toMatchObject({
      code: "appointment.invalid_transition",
    });
    await expect(api().leave(scheduled.id, { version: 3 })).rejects.toMatchObject({
      code: "appointment.invalid_transition",
    });
    const left = await api("recepcao").leave(walkIn.id, { version: 1 });
    expect(left).toMatchObject({ status: "left", left: { name: getMockSession("recepcao").user.name } });
    expect(left.items.map((i) => i.releasedReason)).toEqual(["not_applied"]);
    now = at("2026-11-24", "10:52");
    const done = await api("aplicador").complete(scheduled.id, { version: 3 });
    expect(done).toMatchObject({ status: "completed", completedAt: now.toISOString() });
    await expect(api("caixa").startService(slot.id, { version: 1 })).rejects.toMatchObject({
      code: "access.forbidden",
    });

    const after = await api().queue({ unitId });
    expect(after.summary).toMatchObject({ waiting: 2, inService: 0, completed: 1, left: 1, fitInsWaiting: 2 });
    expect(after.done.map((e) => e.patient.name)).toEqual(["Ana Exemplo", "Duda Exemplo"]);
    const agenda = await api().agenda({ unitId, from: "2026-11-24", to: "2026-11-24" });
    expect(C.agendaSummaryOf(agenda.entries, agenda.days, "2026-11-24", now)).toMatchObject({
      scheduled: 1,
      fitIns: 2,
      walkIns: 1,
      waiting: 2,
      completed: 1,
      left: 1,
      capacity: 20,
      occupied: 2,
    });
  });

  it("recusa o encaixe com a unidade fechada e sem horário livre hoje oferece a demanda espontânea", async () => {
    const walkIn = (n: number) =>
      api().fitIn({ unitId, patientId: appointmentMockId(n), mode: "walk_in", items: dose() });
    now = at("2026-11-24", "18:10");
    await expect(walkIn(50)).rejects.toMatchObject({
      code: "appointment.unit_closed",
      problem: { detail: "A unidade está fora do horário de atendimento agora." },
    });
    now = at("2026-11-29", "10:00");
    await expect(walkIn(50)).rejects.toMatchObject({ problem: { detail: "A unidade não atende aos domingos." } });
    now = at("2026-12-08", "10:00");
    await expect(walkIn(50)).rejects.toMatchObject({
      problem: { detail: "Hoje é feriado (Nossa Senhora da Conceição): a unidade não atende." },
    });
    now = at("2026-11-24", "17:40"); // o horário das 17h30 ainda está em andamento
    const last = await api().fitIn({ unitId, patientId: appointmentMockId(50), mode: "slot", items: dose() });
    expect(last.time).toBe("17:30");
    await expect(
      api().fitIn({ unitId, patientId: appointmentMockId(51), mode: "slot", items: dose() }),
    ).rejects.toMatchObject({ code: "appointment.no_free_slot_today" });
    expect(await walkIn(51)).toMatchObject({ kind: "walk_in", time: "17:40" });
  });

  it("sugere o próximo horário livre, os do mesmo dia, o do dia seguinte e o das outras unidades", async () => {
    for (const time of ["10:30", "11:00"])
      await api().create({ unitId, patientId: ana(), startsAt: at("2026-11-24", time).toISOString(), items: dose() });
    const next = await api().nextAvailable({ unitId });
    expect(C.AppointmentNextAvailableSchema.safeParse(next).success).toBe(true);
    expect(next.first).toMatchObject({ date: "2026-11-24", time: "11:30", available: 1 });
    expect(next.sameDay.map((s) => s.time)).toEqual(["12:00", "12:30", "13:00", "13:30"]);
    expect(next.nextDay).toMatchObject({ date: "2026-11-25", time: "08:00" });
    expect(next.otherUnits).toHaveLength(admin.units.length - 1);
    expect(next).toMatchObject({ openNow: true, searchedUntil: "2027-01-23" });
    expect((await api("gerente").nextAvailable({ unitId })).otherUnits).toEqual([]);

    now = at("2026-11-28", "12:10"); // sábado, depois do expediente
    const monday = await api().nextAvailable({ unitId });
    expect(monday).toMatchObject({ openNow: false, first: { date: "2026-11-30", time: "08:00" } });
    const later = await api().nextAvailable({ unitId, after: at("2026-11-30", "16:45").toISOString() });
    expect(later.first).toMatchObject({ date: "2026-11-30", time: "17:00" });
  });

  it("volta ao padrão da rede apagando a grade própria, com a versão e a permissão", async () => {
    db = makeAppointmentsStore(admin, () => now);
    const own = await api().schedule(unitId);
    expect(own).toMatchObject({ configured: true, capacityPerSlot: 3, version: 1 });
    await expect(api("recepcao").resetSchedule(unitId, { version: 1 })).rejects.toMatchObject({
      code: "access.forbidden",
    });
    await expect(api().resetSchedule(unitId, { version: 2 })).rejects.toMatchObject({
      code: "resource.version_conflict",
    });
    const network = await api("gerente").resetSchedule(unitId, { version: 1 });
    expect(network).toMatchObject({
      configured: false,
      capacityPerSlot: 1,
      version: 0,
      hours: C.NETWORK_DEFAULT_SCHEDULE.hours,
    });
    expect(await api().resetSchedule(unitId, { version: 1 })).toEqual(network); // sem grade própria, nada a apagar
    expect((await api().agenda({ unitId, from: "2026-11-28", to: "2026-11-28" })).units[0]!.scheduleSource).toBe(
      "network",
    );
  });
});
