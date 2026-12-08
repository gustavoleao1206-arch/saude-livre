import { beforeEach, describe, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import {
  createAppointmentsMock,
  makeAppointmentsStore,
  processAppointmentsQueue,
  appointmentMockId,
  type AppointmentsStore,
} from "@/mocks/appointments/data";
import { getCommerceStore, resetCommerceStore } from "@/mocks/commerce/store";
const session = getMockSession("admin");
let db: AppointmentsStore;
let api: ReturnType<typeof createAppointmentsMock>;
const input = (time = "11:00", date = "2026-11-24"): C.AppointmentCreateRequest => ({
  unitId: session.activeUnitId!,
  patientId: db.patients[0]!.id,
  startsAt: C.instantOf(date, time, "America/Maceio").toISOString(),
  items: [{ entitlementId: db.entitlements[0]!.id }],
});
beforeEach(() => {
  resetCommerceStore();
  db = makeAppointmentsStore(session, () => new Date("2026-11-24T13:00:00Z"));
  api = createAppointmentsMock(session, db);
});
describe("Mock da agenda: regras e contratos", () => {
  it("valida contratos, reserva o lote válido na data e impede dose em dois horários", async () => {
    db.lots.unshift({ ...db.lots[0]!, lotId: appointmentMockId(8), expiresOn: "2026-11-23", available: 20 });
    const a = await api.create(input());
    expect(C.AppointmentDetailSchema.safeParse(a).success).toBe(true);
    expect(a.items[0]!.reservation?.lotNumber).toBe("L-DEMO-01");
    expect(db.lots[0]!.available).toBe(20);
    await expect(api.create(input("12:00"))).rejects.toMatchObject({ code: "appointment.entitlement_unavailable" });
    expect(
      (await api.availability({ unitId: a.unitId, date: a.date })).slots.find((s) => s.time === a.time)?.available,
    ).toBe(2);
  });
  it("sem grade própria vale o padrão da rede; recusa domingo, feriado, passado, pessoa inativa e dose de outra unidade", async () => {
    // (ADR-0044) Sem a grade própria: seg–sex 08–18 e sábado 08–12, 1 vaga; domingo e feriados fechados.
    const own = db.schedules.splice(0, 1)[0]!;
    expect(await api.schedule(own.unitId)).toMatchObject({ configured: false, capacityPerSlot: 1, version: 0 });
    for (const date of ["2026-11-29", "2026-11-20", "2026-12-08"])
      await expect(api.create(input("11:00", date))).rejects.toMatchObject({ code: "appointment.slot_unavailable" });
    const sunday = await api.availability({ unitId: own.unitId, date: "2026-11-29" });
    expect(sunday).toMatchObject({ closedReason: "sunday", holiday: null, slots: [] });
    const holiday = await api.availability({ unitId: own.unitId, date: "2026-12-08" });
    expect(holiday).toMatchObject({ closedReason: "holiday", holiday: { scope: "municipal" } });
    const saturday = await api.availability({ unitId: own.unitId, date: "2026-11-28" });
    expect(saturday.slots.map((x) => x.time)).toEqual([
      "08:00",
      "08:30",
      "09:00",
      "09:30",
      "10:00",
      "10:30",
      "11:00",
      "11:30",
    ]);
    const a = await api.create(input());
    expect(a).toMatchObject({ kind: "scheduled", slotted: true, authorizedBy: null, serviceStarted: null, left: null });
    await api.cancel(a.id, { version: 1, reason: "other" });
    db.schedules.push(own);
    await expect(api.create(input("09:00"))).rejects.toMatchObject({ code: "appointment.slot_unavailable" });
    db.patients[0]!.active = false;
    await expect(api.create(input())).rejects.toMatchObject({ code: "appointment.patient_unavailable" });
    db.patients[0]!.active = true;
    db.entitlements[0]!.soldUnitId = appointmentMockId(90);
    await expect(api.create(input())).rejects.toMatchObject({ code: "appointment.entitlement_unavailable" });
  });
  it("não passa da vaga nem com motivo (0.49.0), recusa a pessoa duas vezes no horário e avisa sem bloquear", async () => {
    db.schedules[0]!.capacityPerSlot = 1;
    await api.create(input());
    const v = { ...input(), items: [{ vaccineId: db.vaccines[0]!.id }] };
    await expect(api.create(v)).rejects.toMatchObject({ code: "appointment.slot_full" });
    await expect(api.create({ ...v, overbookReason: "family_group" })).rejects.toMatchObject({
      code: "appointment.slot_full",
    });
    db.schedules[0]!.capacityPerSlot = 2;
    await expect(api.create(v)).rejects.toMatchObject({ code: "appointment.patient_conflict" });
    db.patients[0]!.due[db.vaccines[0]!.id] = "2026-11-26";
    const a = await api.create({ ...v, startsAt: input("12:00").startsAt });
    expect(a.warnings.map((w) => w.kind)).toEqual(["before_due_date"]);
    expect(a.items[0]!.toSell).toBe(true);
  });
  it("remarca com novo id, libera o antigo e protege a versão", async () => {
    const a = await api.create(input());
    const b = await api.reschedule(a.id, { version: 1, startsAt: input("12:00").startsAt });
    expect(b.id).not.toBe(a.id);
    expect(b.rescheduledFromId).toBe(a.id);
    expect((await api.get(a.id)).rescheduledToId).toBe(b.id);
    expect(db.lots[0]!.available).toBe(29);
    await expect(api.cancel(b.id, { version: 4, reason: "other" })).rejects.toMatchObject({
      code: "resource.version_conflict",
    });
    await api.cancel(b.id, { version: 1, reason: "patient_request" });
    expect(db.entitlements[0]!.status).toBe("pending");
    expect(db.lots[0]!.available).toBe(30);
  });
  it("remarcação recusada não solta a reserva nem a vaga original", async () => {
    const a = await api.create(input());
    await expect(api.reschedule(a.id, { version: 1, startsAt: input("09:00").startsAt })).rejects.toMatchObject({
      code: "appointment.slot_unavailable",
    });
    expect((await api.get(a.id)).status).toBe("scheduled");
    expect(db.lots[0]!.available).toBe(29);
  });
  it("chegada somente no dia, falta somente depois; devolve a dose sem multa", async () => {
    const a = await api.create(input("11:00", "2026-11-25"));
    await expect(api.checkIn(a.id, { version: 1 })).rejects.toMatchObject({
      code: "appointment.invalid_transition",
      problem: { detail: expect.stringMatching(/dia do horário/) },
    });
    await expect(api.noShow(a.id, { version: 1 })).rejects.toMatchObject({ code: "appointment.invalid_transition" });
    db.now = () => new Date("2026-11-25T15:00:00Z");
    await api.noShow(a.id, { version: 1 });
    expect(db.entitlements[0]!.status).toBe("pending");
    const b = await api.create(input("13:00", "2026-11-25"));
    expect((await api.checkIn(b.id, { version: 1 })).status).toBe("arrived");
    await expect(api.cancel(b.id, { version: 2, reason: "other" })).rejects.toMatchObject({
      code: "appointment.invalid_transition",
    });
  });
  it("grade versionada, exceção com afetados e pendências", async () => {
    const a = await api.create(input());
    const s = await api.schedule(a.unitId);
    await expect(api.updateSchedule(a.unitId, { ...s, version: 0 })).rejects.toMatchObject({
      code: "resource.version_conflict",
    });
    const x = await api.createException(a.unitId, { date: a.date, kind: "closed", reason: "Feriado de demonstração" });
    expect(x.affectedAppointments).toBe(1);
    expect((await api.followUp({ unitId: a.unitId, reason: "outside_schedule" })).items).toHaveLength(1);
    expect((await api.availability({ unitId: a.unitId, date: a.date })).closedReason).toBe("exception");
    await api.removeException(a.unitId, x.id);
    expect((await api.followUp({ unitId: a.unitId })).items).toHaveLength(0);
  });
  it("A1: canal desligado, a confirmação fica na fila e a recepção confirma por telefone", async () => {
    db.messaging = "disabled";
    const amanha = await api.create(input("11:00", "2026-11-25"));
    const depois = await api.create({ ...input("11:00", "2026-11-26"), items: [{ vaccineId: db.vaccines[0]!.id }] });
    let lista = await api.followUp({ unitId: amanha.unitId });
    expect(lista.messaging).toBe("disabled");
    expect(lista.items.map((i) => [i.appointment.id, i.reasons])).toEqual([[amanha.id, ["confirm_by_phone"]]]);
    processAppointmentsQueue(db);
    expect((await api.get(amanha.id)).messages[0]).toMatchObject({ status: "queued", attempts: 0 });
    lista = await api.followUp({ unitId: amanha.unitId, reason: "confirm_by_phone" });
    expect(lista.items.map((i) => i.appointment.id)).toEqual([amanha.id]);
    expect(C.AppointmentFollowUpListSchema.safeParse(lista).success).toBe(true);
    await api.registerContact(amanha.id, { channel: "phone_call", outcome: "no_answer" });
    expect((await api.followUp({ unitId: amanha.unitId })).items[0]).toMatchObject({
      reasons: ["confirm_by_phone"],
      lastContact: { outcome: "no_answer" },
    });
    await api.registerContact(amanha.id, { channel: "phone_call", outcome: "confirmed" });
    expect((await api.followUp({ unitId: amanha.unitId })).items).toHaveLength(0);
    expect(depois.status).toBe("scheduled");
  });
  it("fila simulada na véspera, contato confirma e oposição persiste", async () => {
    const a = await api.create(input("11:00", "2026-11-25"));
    db.now = () => new Date("2026-11-24T09:00:00Z");
    processAppointmentsQueue(db);
    expect((await api.get(a.id)).messages).toHaveLength(0);
    db.now = () => new Date("2026-11-24T13:00:00Z");
    processAppointmentsQueue(db);
    processAppointmentsQueue(db);
    const m = (await api.get(a.id)).messages;
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ simulated: true, status: "sent", attempts: 1 });
    expect((await api.followUp({ unitId: a.unitId })).items[0]?.reasons).toContain("no_reply");
    await api.registerContact(a.id, { channel: "phone_call", outcome: "confirmed" });
    expect((await api.get(a.id)).status).toBe("confirmed");
    await api.registerContact(a.id, { channel: "whatsapp", outcome: "opted_out" });
    expect(db.patients[0]!.contact!.whatsappOptedOut).toBe(true);
  });
  it("espera a janela de reserva e filtra unidade, tenant e permissões", async () => {
    const a = await api.create(input("11:00", "2026-12-09"));
    expect(a.items[0]?.reservationState).toBe("waiting");
    const reader = createAppointmentsMock(
      { ...session, permissions: ["appointments.read"], networkPermissions: [] },
      db,
    );
    await expect(reader.create(input())).rejects.toMatchObject({ code: "access.forbidden" });
    await expect(reader.list({ unitId: session.units[1]!.id, from: a.date, to: a.date })).rejects.toMatchObject({
      code: "access.forbidden",
    });
    const outsider = createAppointmentsMock(
      { ...session, tenant: { ...session.tenant, id: appointmentMockId(99) } },
      db,
    );
    await expect(outsider.get(a.id)).rejects.toMatchObject({ code: "access.forbidden" });
  });
});

describe("Próximas doses da agenda", () => {
  const query = () => ({ unitId: session.activeUnitId!, patientId: db.patients[0]!.id });
  it("Recepção recebe o esquema com due/upcoming e apenas as vacinas ativas de cada linha", async () => {
    const reception = getMockSession("recepcao");
    expect(reception.permissions).not.toContain("applications.read");
    expect(reception.permissions).not.toContain("stock.read");
    db.vaccines.push(
      { ...db.vaccines[0]!, id: appointmentMockId(70) },
      { ...db.vaccines[0]!, id: appointmentMockId(71), active: false },
    );
    const result = await createAppointmentsMock(reception, db).nextDoses(query());
    expect(C.AppointmentNextDosesSchema.parse(result)).toEqual(result);
    expect(result).toEqual({
      patientId: db.patients[0]!.id,
      evaluatedOn: "2026-11-24",
      unavailable: null,
      items: [
        {
          group: "hepatitis_b",
          dose: "D1",
          status: "upcoming",
          dueFrom: "2026-11-26",
          note: null,
          vaccineIds: [db.vaccines[0]!.id, appointmentMockId(70)],
        },
        {
          group: "influenza",
          dose: "DA",
          status: "due",
          dueFrom: "2026-11-24",
          note: null,
          vaccineIds: [db.vaccines[1]!.id],
        },
      ],
    });
    result.items[0]!.vaccineIds.length = 0;
    expect((await api.nextDoses(query())).items[0]!.vaccineIds).toHaveLength(2);
  });
  it("usa o dia da unidade e muda upcoming para due no dia previsto, sem exigir appointments.read", async () => {
    const manager = createAppointmentsMock(
      { ...session, permissions: ["appointments.manage"], networkPermissions: [] },
      db,
    );
    db.now = () => new Date("2026-11-26T01:00:00Z");
    expect(await manager.nextDoses(query())).toMatchObject({
      evaluatedOn: "2026-11-25",
      items: [expect.objectContaining({ status: "upcoming" }), expect.anything()],
    });
    db.now = () => new Date("2026-11-26T03:00:00Z");
    expect(await manager.nextDoses(query())).toMatchObject({
      evaluatedOn: "2026-11-26",
      items: [expect.objectContaining({ status: "due" }), expect.anything()],
    });
  });
  it("exige appointments.manage na unidade ativa e isola o tenant", async () => {
    const reader = createAppointmentsMock(
      { ...session, permissions: ["appointments.read"], networkPermissions: [] },
      db,
    );
    await expect(reader.nextDoses(query())).rejects.toMatchObject({ code: "access.forbidden" });
    await expect(api.nextDoses({ ...query(), unitId: session.units[1]!.id })).rejects.toMatchObject({
      code: "access.forbidden",
    });
    const outsider = createAppointmentsMock(
      { ...session, tenant: { ...session.tenant, id: appointmentMockId(99) } },
      db,
    );
    await expect(outsider.nextDoses(query())).rejects.toMatchObject({ code: "access.forbidden" });
  });
  it("devolve 404 para pessoa desconhecida", async () => {
    await expect(api.nextDoses({ ...query(), patientId: appointmentMockId(99) })).rejects.toMatchObject({
      code: "resource.not_found",
      problem: { status: 404 },
    });
  });
  it.each(["unitId", "patientId"] as const)("valida %s no esquema da consulta", async (field) => {
    await expect(api.nextDoses({ ...query(), [field]: "inválido" })).rejects.toMatchObject({
      code: "validation_failed",
    });
  });
  it("valida também o esquema da resposta", async () => {
    db.patients[0]!.nextDoses[0]!.dueFrom = "data inválida";
    await expect(api.nextDoses(query())).rejects.toThrow();
  });
  it("retorna no_birth_date sem linhas quando a pessoa não tem nascimento", async () => {
    db.patients[0]!.birthDate = null;
    expect(await api.nextDoses(query())).toMatchObject({ unavailable: "no_birth_date", items: [] });
  });
  it("retorna uma lista vazia quando não há próximas doses", async () => {
    db.patients[0]!.nextDoses = [];
    expect(await api.nextDoses(query())).toMatchObject({ unavailable: null, items: [] });
  });
});

it.each(["package", "single", "toSell"] as const)(
  "monta cobertura da agenda pelo estado de vendas: %s",
  async (kind) => {
    const commerce = getCommerceStore(session);
    const dose = structuredClone(db.entitlements[0]!);
    dose.package =
      kind === "single"
        ? undefined
        : {
            packageId: appointmentMockId(600),
            packageName: "Pacote sintético",
            position: 1,
            vaccineDoses: 1,
            listPrice: "100.00",
            allocatedAmount: "80.00",
            dueAt: db.now().toISOString(),
            usableUntil: null,
            expired: false,
          };
    commerce.entitlements.push(dose);
    const before = structuredClone(commerce);
    const request = input();
    if (kind === "toSell") request.items = [{ vaccineId: dose.vaccineId }];
    const appointment = await api.create(request);
    const expected =
      kind === "package" ? { packageId: dose.package!.packageId, packageName: dose.package!.packageName } : null;
    expect(C.AppointmentDetailSchema.parse(appointment).items[0]!.package).toEqual(expected);
    const list = await api.list({ unitId: appointment.unitId, from: appointment.date, to: appointment.date });
    expect(list.items[0]!.items[0]!.package).toEqual(expected);
    expect((await api.get(appointment.id)).items[0]!.package).toEqual(expected);
    const rescheduled = await api.reschedule(appointment.id, {
      version: appointment.version,
      startsAt: input("12:00").startsAt,
    });
    expect(rescheduled.items[0]!.package).toEqual(expected);
    expect((await api.checkIn(rescheduled.id, { version: rescheduled.version })).items[0]!.package).toEqual(expected);
    expect(commerce).toEqual(before);
  },
);
describe("Mock da agenda: o esquema inteiro (A2)", () => {
  const hpv = () => db.vaccines.find((v) => v.cardGroup === "hpv")!;
  const at = (date: string, time: string) => C.instantOf(date, time, "America/Maceio").toISOString();
  it("propõe as doses seguintes pela idade, agenda em lote e não repete a dose já agendada", async () => {
    const source = await api.create({ ...input(), items: [{ vaccineId: hpv().id }] });
    const plan = C.AppointmentSeriesPlanSchema.parse(await api.seriesPlan(source.id));
    expect(plan.unavailable).toBeNull();
    expect(plan.horizon).toBe("2027-02-22");
    // 30 anos: a 2ª um mês depois (no mesmo horário de origem) e a 3ª fora do prazo da agenda.
    expect(plan.items.map((d) => [d.dose, d.state, d.date, d.time])).toEqual([
      ["D2", "proposed", "2026-12-24", "11:00"],
      ["D3", "beyond_horizon", null, null],
    ]);
    expect(plan.items[0]!.entitlementId).toBeNull();
    const entries = C.seriesEntries(plan.items);
    expect(entries).toEqual([{ startsAt: at("2026-12-24", "11:00"), items: [{ vaccineId: hpv().id }] }]);
    const created = await api.createSeries(source.id, { appointments: entries });
    expect(C.AppointmentSeriesCreatedSchema.parse(created).items.map((a) => [a.date, a.time])).toEqual([
      ["2026-12-24", "11:00"],
    ]);
    const again = await api.seriesPlan(source.id);
    expect(again.items.map((d) => [d.dose, d.state])).toEqual([["D3", "beyond_horizon"]]);
  });
  it("tudo ou nada: o erro aponta o agendamento do lote e nada fica criado", async () => {
    const source = await api.create({ ...input(), items: [{ vaccineId: hpv().id }] });
    const before = db.appointments.length;
    const lots = structuredClone(db.lots);
    await expect(
      api.createSeries(source.id, {
        appointments: [{ startsAt: at("2026-11-24", "10:30"), items: [{ vaccineId: hpv().id }] }],
      }),
    ).rejects.toMatchObject({ code: "validation_failed", problem: { errors: [{ path: "appointments.0.startsAt" }] } });
    await expect(
      api.createSeries(source.id, {
        appointments: [
          { startsAt: at("2026-12-24", "11:00"), items: [{ entitlementId: db.entitlements[0]!.id }] },
          // 26/12/2026 é sábado: a grade do mock só abre de segunda a sexta.
          { startsAt: at("2026-12-26", "11:00"), items: [{ vaccineId: hpv().id }] },
        ],
      }),
    ).rejects.toMatchObject({
      code: "appointment.slot_unavailable",
      problem: { errors: [{ path: "appointments.1.startsAt" }] },
    });
    expect(db.appointments).toHaveLength(before);
    expect(db.entitlements[0]!.status).toBe("pending");
    expect(db.lots).toEqual(lots);
  });
  it("sem a data de nascimento não há proposta, e o horário encerrado recusa", async () => {
    const source = await api.create({ ...input(), items: [{ vaccineId: hpv().id }] });
    db.patients[0]!.birthDate = null;
    const plan = await api.seriesPlan(source.id);
    expect(plan.unavailable).toBe("no_birth_date");
    expect(plan.items).toEqual([]);
    db.patients[0]!.birthDate = "1996-01-01";
    await api.cancel(source.id, { version: source.version, reason: "patient_request" });
    await expect(api.seriesPlan(source.id)).rejects.toMatchObject({ code: "appointment.invalid_transition" });
  });
});
