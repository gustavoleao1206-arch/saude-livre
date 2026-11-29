import { expect, it } from "vitest";
import { describeChanges } from "@/features/admin/audit-changes";
it("traduz os campos e códigos de auditoria da agenda sem dados clínicos", () => {
  const rows = describeChanges({
    slotMinutes: 30,
    capacityPerSlot: 3,
    minNoticeMinutes: 60,
    maxAdvanceDays: 90,
    periods: 10,
    affectedAppointments: 2,
    date: "2026-11-24",
    time: "08:00",
    items: 2,
    toSell: 1,
    overbookReason: "travel",
    reserved: 1,
    beforeDueDate: 0,
    fromId: "id-exemplo",
    releasedDoses: 2,
    withoutReservation: 1,
    byJob: true,
    via: "whatsapp",
    channel: "phone_call",
    outcome: "opted_out",
    reply: "reschedule",
    template: "appointment_confirmation",
    released: 2,
    reReserved: 1,
    withoutStock: 1,
    kind: "special_hours",
    reason: "unit_request",
  });
  expect(rows).toContainEqual({ label: "Motivo do encaixe", value: "Viagem" });
  expect(rows).toContainEqual({ label: "Resultado do contato", value: "Não quer mais mensagens" });
  expect(rows).toContainEqual({ label: "Data", value: "24/11/2026" });
  expect(rows).toContainEqual({ label: "Motivo", value: "A pedido da unidade" });
  expect(rows.every((r) => r.label !== "withoutStock")).toBe(true);
});
