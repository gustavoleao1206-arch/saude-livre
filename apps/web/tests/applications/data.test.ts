import { beforeEach, describe, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createApplicationsData } from "@/mocks/applications/data";
import { applicationsStore as db, applicationId, resetApplicationsStore } from "@/mocks/applications/store";
import { getMockSession } from "@/mocks/session";
const session = getMockSession();
const api = () => createApplicationsData(session);
const input = (index = 0): C.ApplicationCreateRequest => ({
  unitId: session.activeUnitId!,
  entitlementId: db.entitlements[index]!.id,
  lotId: db.lots[0]!.lotId,
  dose: "D1",
  route: "intramuscular",
  site: "left_deltoid",
  screeningVersion: db.screening.version,
  screening: db.screening.questions.map((q) => ({ questionId: q.id, answer: "no" })),
});
beforeEach(resetApplicationsStore);
describe("Mock M08: transação e guardas", () => {
  it("consome apenas uma vez o direito e a dose do lote", async () => {
    const result = await Promise.allSettled([api().apply(input()), api().apply(input())]);
    expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(db.lots[0]!.availableDoses).toBe(4);
    expect(db.entitlements[0]!.status).toBe("applied");
    expect(db.applications).toHaveLength(1);
  });
  it("aplica direito agendado e impede reutilizá-lo", async () => {
    await api().apply(input(3));
    expect(db.entitlements[3]!.status).toBe("applied");
    expect(db.lots[0]!.availableDoses).toBe(4);
    await expect(api().apply(input(3))).rejects.toMatchObject({ code: "application.entitlement_unavailable" });
  });
  it("prioriza a reserva mesmo sem saldo livre e não a oferece para outra dose", async () => {
    db.lots[1]!.availableDoses = 0;
    const options = await api().options(input(2));
    expect(options.lots[0]).toMatchObject({ lotId: db.lots[1]!.lotId, reserved: true, availableDoses: 1 });
    expect((await api().options(input())).lots.map((lot) => lot.lotId)).toEqual([db.lots[0]!.lotId]);
    await api().apply({ ...input(2), lotId: db.lots[1]!.lotId });
    expect(db.lots[1]!.availableDoses).toBe(0);
    expect(db.entitlements[2]!.status).toBe("applied");
    expect(db.reservations).toEqual({});
  });
  it("preserva a reserva sem motivo e a libera ao aplicar em outro lote com motivo", async () => {
    const v = input(2);
    await expect(api().apply(v)).rejects.toMatchObject({ problem: { errors: [{ path: "lotReason" }] } });
    expect(db.entitlements[2]!.status).toBe("reserved");
    expect(db.reservations[v.entitlementId]).toBe(db.lots[1]!.lotId);
    expect(db.lots.map((lot) => lot.availableDoses)).toEqual([5, 5]);
    const result = await api().apply({ ...v, lotReason: "Troca de lote sintética." });
    expect(result.alerts).toContain("lot_outside_fefo");
    expect(db.lots.map((lot) => lot.availableDoses)).toEqual([4, 6]);
    expect(db.entitlements[2]!.status).toBe("applied");
    expect(db.reservations).toEqual({});
  });
  it("bloqueia risco impeditivo sem nenhuma baixa", async () => {
    const v = input();
    v.screening[0]!.answer = "yes";
    await expect(api().apply(v)).rejects.toMatchObject({ code: "application.screening_blocked" });
    expect(db.lots[0]!.availableDoses).toBe(5);
    expect(db.entitlements[0]!.status).toBe("pending");
  });
  it("exige confirmação de risco e motivo fora do FEFO", async () => {
    const v = input();
    v.screening[1]!.answer = "yes";
    v.lotId = db.lots[1]!.lotId;
    await expect(api().apply(v)).rejects.toMatchObject({ problem: { errors: [{ path: "riskConfirmation" }] } });
    v.riskConfirmation = "Motivo sintético";
    await expect(api().apply(v)).rejects.toMatchObject({ problem: { errors: [{ path: "lotReason" }] } });
    const a = await api().apply({ ...v, lotReason: "Motivo sintético" });
    expect(a.alerts).toEqual(["screening_risk", "lot_outside_fefo"]);
  });
  it("menor exige vínculo ativo", async () => {
    await expect(api().apply(input(1))).rejects.toMatchObject({ code: "application.guardian_required" });
    db.patients[1]!.guardians[0]!.active = false;
    await expect(api().apply({ ...input(1), guardianId: applicationId(80) })).rejects.toMatchObject({
      code: "application.guardian_required",
    });
    db.patients[1]!.guardians[0]!.active = true;
    expect((await api().apply({ ...input(1), guardianId: applicationId(80) })).guardian?.personId).toBe(
      applicationId(80),
    );
  });
  it("recusa versão antiga, respostas repetidas ou incompletas", async () => {
    await expect(api().apply({ ...input(), screeningVersion: 2 })).rejects.toMatchObject({
      code: "application.screening_outdated",
    });
    await expect(api().apply({ ...input(), screening: [input().screening[0]!] })).rejects.toMatchObject({
      code: "validation_failed",
    });
    await expect(
      api().apply({ ...input(), screening: [input().screening[0]!, input().screening[0]!] }),
    ).rejects.toMatchObject({ code: "validation_failed" });
  });
  it.each(["expired", "blocked", "empty"])("recusa lote %s", async (kind) => {
    if (kind === "expired") db.lots[0]!.expiresOn = "2020-01-01";
    if (kind === "blocked") db.blockedLots.push(db.lots[0]!.lotId);
    if (kind === "empty") db.lots[0]!.availableDoses = 0;
    await expect(api().apply(input())).rejects.toMatchObject({ code: "application.lot_unavailable" });
    expect(db.entitlements[0]!.status).toBe("pending");
  });
  it("exige registro profissional", async () => {
    db.registries[session.user.id] = null;
    await expect(api().apply(input())).rejects.toMatchObject({ code: "application.registry_required" });
  });
  it("estorno exige outra pessoa, permissão e motivo; devolve uma vez", async () => {
    const a = await api().apply(input());
    await expect(api().reverse(a.id, { reason: "Correção sintética" })).rejects.toMatchObject({
      code: "application.self_reversal",
    });
    const other = { ...session, user: { ...session.user, id: applicationId(300) } };
    await expect(
      createApplicationsData({ ...other, permissions: [], networkPermissions: [] }).reverse(a.id, {
        reason: "Correção sintética",
      }),
    ).rejects.toMatchObject({ code: "access.forbidden" });
    const reviewer = createApplicationsData(other);
    await expect(reviewer.reverse(a.id, { reason: "" })).rejects.toMatchObject({ code: "validation_failed" });
    await reviewer.reverse(a.id, { reason: "Correção sintética" });
    await expect(reviewer.reverse(a.id, { reason: "Correção sintética" })).rejects.toMatchObject({
      code: "application.already_reversed",
    });
    expect(db.lots[0]!.availableDoses).toBe(5);
    expect(db.entitlements[0]!.status).toBe("pending");
    expect(db.applications).toHaveLength(1);
  });
});
