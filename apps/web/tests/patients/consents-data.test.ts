import { beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createPatientsMock } from "@/mocks/patients/data";
import { getPatientStore, patientId, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { createAdminData } from "@/mocks/admin/data";
import { createAdminStore } from "@/mocks/admin/store";
import { getMockSession } from "@/mocks/session";
const api = () => createPatientsMock(getMockSession());
const input: C.ConsentRecordRequest = {
  purpose: "vaccination_reminders",
  channels: ["whatsapp", "sms"],
  termId: patientId(200),
  givenBy: "guardian",
  givenByGuardianId: patientId(1),
  method: "digital",
};
beforeEach(() => {
  resetPatientsStore();
  patientMockControls.latencyMs = 0;
});
it("revoga parcialmente menor inativo sem responsável efetivo, mas recusa ampliação", async () => {
  await api().recordConsent(patientId(3), input);
  getPatientStore().people[0]!.status = "inactive";
  getPatientStore().people[2]!.status = "inactive";
  await api().recordConsent(patientId(3), { ...input, channels: ["whatsapp"] });
  expect((await api().consents(patientId(3))).history[0]!.channels).toEqual(["whatsapp"]);
  await expect(api().recordConsent(patientId(3), input)).rejects.toMatchObject({ code: "patient.inactive" });
  await api().recordConsent(patientId(3), {
    ...input,
    channels: [],
    termId: null,
    givenBy: "self",
    givenByGuardianId: undefined,
  });
  expect((await api().consents(patientId(3))).current.every((s) => !s.canContact)).toBe(true);
});
it("WhatsApp exige marcação; menor usa contatos próprios ou dos responsáveis legais", async () => {
  const db = getPatientStore();
  db.people[1]!.phones = [];
  db.people[0]!.phones = [{ number: "+5582999998888", whatsapp: false }];
  expect(
    (await api().consents(patientId(3))).current.find((s) => s.channel === "whatsapp" && s.authorized)?.blockedBy,
  ).toBe("no_contact");
  db.people[2]!.phones = [{ number: "+5582999998888", whatsapp: true }];
  expect(
    (await api().consents(patientId(3))).current.find((s) => s.channel === "whatsapp" && s.authorized)?.canContact,
  ).toBe(true);
  db.people[2]!.phones = [];
  db.people[0]!.phones[0]!.whatsapp = true;
  expect(
    (await api().consents(patientId(3))).current.find((s) => s.channel === "whatsapp" && s.authorized)?.canContact,
  ).toBe(true);
});
it("aos 18 anos o registro do responsável perde efeito e volta a valer o cadastro (ADR-0043)", async () => {
  getPatientStore().people[2]!.birthDate = "2000-01-01";
  const current = (await api().consents(patientId(3))).current;
  expect(current.some((s) => s.blockedBy === "giver_no_longer_valid")).toBe(false);
  expect(current.filter((s) => s.purpose === input.purpose).every((s) => s.authorized)).toBe(true);
});
it("publica snapshot dos CNPJs ativos, repetição é idempotente e tenants são isolados", async () => {
  const db = getPatientStore(),
    a = api();
  const draft = await a.draftConsentTerm({ purpose: "promotions", body: "Texto fictício de promoção revisado." });
  const second = await a.draftConsentTerm({ purpose: "promotions", body: "Outra versão fictícia para revisão." });
  expect(second.version).toBe(draft.version + 1);
  db.controllers = db.controllers.slice(0, 1);
  const published = await a.publishConsentTerm(draft.id);
  expect(published.controllers).toEqual(db.controllers);
  db.controllers = [];
  expect(await a.publishConsentTerm(draft.id)).toEqual(published);
  const session = getMockSession();
  session.tenant.id = "10000000-0000-4000-8000-000000009999";
  expect((await createPatientsMock(session).consentTerms()).items.some((t) => t.id === draft.id)).toBe(false);
});
it("mudanças nos CNPJs da administração atualizam a prévia no mesmo tenant", async () => {
  const session = getMockSession(),
    store = createAdminStore();
  const admin = createAdminData(session, { store, latencyMs: 0 });
  const draft = await api().draftConsentTerm({ purpose: "promotions", body: "Texto fictício a ser publicado." });
  await admin.setLegalEntityStatus(store.entities[0]!.id, "inactive");
  const preview = (await api().consentTerms()).items.find((t) => t.id === draft.id)!;
  expect(preview.controllers).toHaveLength(1);
  expect((await api().publishConsentTerm(draft.id)).controllers).toEqual(preview.controllers);
  await admin.setLegalEntityStatus(store.entities[0]!.id, "active");
  expect((await api().consentTerms()).items.find((t) => t.id === draft.id)!.controllersOutdated).toBe(true);
});
it("mock de configurações mescla limites e rejeita incoerência parcial", async () => {
  const store = createAdminStore(),
    admin = createAdminData(getMockSession(), { store, latencyMs: 0 });
  await expect(admin.updateSecuritySettings({ identifierRevealsPerHour: 101 })).rejects.toMatchObject({
    code: "validation_failed",
  });
  expect(store.settings.identifierRevealsPerHour).toBe(C.DEFAULT_SECURITY_SETTINGS.identifierRevealsPerHour);
  const value = await admin.updateSecuritySettings({ mfaRequiredForAll: true, identifierRevealsPerHour: 40 });
  expect(value).toMatchObject({ mfaRequiredForAll: true, identifierRevealsPerHour: 40, identifierRevealsPerDay: 100 });
});
it("revogação não aceita responsável de outra pessoa e aponta o campo", async () => {
  await expect(
    api().recordConsent(patientId(3), { ...input, channels: [], givenByGuardianId: patientId(9) }),
  ).rejects.toMatchObject({
    code: "consent.guardian_required",
    problem: { errors: [expect.objectContaining({ path: "givenByGuardianId" })] },
  });
});
it("erro no termo inicial aponta o campo aninhado e não deixa cadastro parcial", async () => {
  const before = getPatientStore().people.length;
  await expect(
    api().create({
      fullName: "Criança Sintética Consentimento",
      birthDate: "2020-01-01",
      sex: "female",
      cpfPending: true,
      guardians: [{ guardianId: patientId(1), relationship: "mother", isLegal: true, isFinancial: true }],
      initialConsents: [{ ...input, givenByGuardianIndex: 0, termId: patientId(201) }],
    }),
  ).rejects.toMatchObject({
    code: "consent.term_invalid",
    problem: { errors: [expect.objectContaining({ path: "initialConsents.0.termId" })] },
  });
  expect(getPatientStore().people).toHaveLength(before);
});
it("revogação parcial exige termo e autor originais; troca de autor é nova autorização", async () => {
  const a = api();
  await a.recordConsent(patientId(3), input);
  const draft = await a.draftConsentTerm({
    purpose: input.purpose,
    body: "Outra versão fictícia do termo de autorização.",
  });
  await a.publishConsentTerm(draft.id);
  await expect(
    a.recordConsent(patientId(3), { ...input, channels: ["whatsapp"], termId: draft.id }),
  ).rejects.toMatchObject({ code: "consent.term_invalid" });
  getPatientStore().people[0]!.status = "inactive";
  getPatientStore().people[1]!.status = "inactive";
  await expect(
    a.recordConsent(patientId(3), { ...input, channels: ["whatsapp"], givenBy: "self", givenByGuardianId: undefined }),
  ).rejects.toMatchObject({ code: "consent.guardian_required" });
  const before = (await a.consents(patientId(3))).history.length;
  await a.recordConsent(patientId(3), { ...input, channels: ["whatsapp"] });
  const result = await a.consents(patientId(3));
  expect(result.history).toHaveLength(before + 1);
  expect(result.history[0]).toMatchObject({
    givenBy: "guardian",
    givenByGuardian: { id: patientId(1) },
    term: { id: patientId(200) },
  });
  // Sem responsável legal efetivo, o registro da mãe não vale: volta a valer o cadastro (ADR-0043).
  expect(result.current.filter((s) => s.purpose === input.purpose).every((s) => s.authorized)).toBe(true);
  getPatientStore().people[2]!.birthDate = "2000-01-01";
  expect((await a.consents(patientId(3))).current.some((s) => s.blockedBy === "giver_no_longer_valid")).toBe(false);
});
it("novo titular com menos canais é autorização: exige ativo e termo publicado", async () => {
  const a = api();
  await a.recordConsent(patientId(3), input);
  const db = getPatientStore();
  db.people[2]!.birthDate = "2000-01-01";
  const self = {
    ...input,
    channels: ["whatsapp"] as C.ConsentChannel[],
    givenBy: "self" as const,
    givenByGuardianId: undefined,
  };
  db.people[2]!.status = "inactive";
  await expect(a.recordConsent(patientId(3), self)).rejects.toMatchObject({ code: "patient.inactive" });
  db.people[2]!.status = "active";
  await expect(a.recordConsent(patientId(3), { ...self, termId: patientId(201) })).rejects.toMatchObject({
    code: "consent.term_invalid",
  });
  await a.recordConsent(patientId(3), self);
  expect((await a.consents(patientId(3))).history[0]!.givenBy).toBe("self");
});
it("trocar para outro responsável efetivo com menos canais exige termo publicado e registra novo autor", async () => {
  const a = api();
  await a.recordConsent(patientId(3), input);
  const draft = await a.draftConsentTerm({
    purpose: input.purpose,
    body: "Termo fictício ainda em rascunho para nova autorização.",
  });
  const other = {
    ...input,
    channels: ["sms"] as C.ConsentChannel[],
    givenByGuardianId: patientId(2),
    termId: draft.id,
  };
  await expect(a.recordConsent(patientId(3), other)).rejects.toMatchObject({ code: "consent.term_invalid" });
  await a.publishConsentTerm(draft.id);
  await a.recordConsent(patientId(3), other);
  expect((await a.consents(patientId(3))).history[0]).toMatchObject({
    givenByGuardian: { id: patientId(2) },
    term: { id: draft.id },
  });
});
it("blockedBy prioriza inativo sobre não autorizado e contato ausente", async () => {
  const db = getPatientStore();
  db.people[2]!.birthDate = "2000-01-01";
  db.people[2]!.status = "inactive";
  expect((await api().consents(patientId(3))).current.every((s) => s.blockedBy === "inactive")).toBe(true);
  db.people[2]!.status = "active";
  const current = (await api().consents(patientId(3))).current;
  expect(current.filter((s) => !s.authorized).every((s) => s.blockedBy === "not_authorized")).toBe(true);
  expect(current.filter((s) => s.authorized).every((s) => s.blockedBy === null || s.blockedBy === "no_contact")).toBe(
    true,
  );
});
it("publicar de novo recalcula desatualização sem mudar snapshot, autor ou data", async () => {
  const a = api(),
    db = getPatientStore();
  const active = structuredClone(db.controllers);
  db.controllers = active.slice(0, 1);
  const draft = await a.draftConsentTerm({
    purpose: "promotions",
    body: "Termo fictício para testar publicação idempotente.",
  });
  const published = await a.publishConsentTerm(draft.id);
  db.controllers = active;
  expect(await a.publishConsentTerm(draft.id)).toEqual({ ...published, controllersOutdated: true });
  db.controllers = active.slice(0, 1);
  expect(await a.publishConsentTerm(draft.id)).toEqual(published);
});
it("ordena CNPJs pela razão social e desempata pelo CNPJ na prévia e publicação", async () => {
  const db = getPatientStore(),
    a = api();
  const [first, second] = db.controllers;
  db.controllers = [
    { ...first!, corporateName: "Zeta Fictícia" },
    { ...second!, corporateName: "Alfa Fictícia" },
  ];
  const draft = await a.draftConsentTerm({
    purpose: "promotions",
    body: "Texto fictício para conferir a ordem dos controladores.",
  });
  expect(draft.controllers.map((c) => c.corporateName)).toEqual(["Alfa Fictícia", "Zeta Fictícia"]);
  db.controllers = db.controllers
    .map((c) => ({ ...c, corporateName: "Mesmo Nome Fictício" }))
    .sort((a, b) => b.cnpj.localeCompare(a.cnpj));
  const preview = (await a.consentTerms()).items.find((t) => t.id === draft.id)!;
  expect(preview.controllers.map((c) => c.cnpj)).toEqual(db.controllers.map((c) => c.cnpj).sort());
  expect((await a.publishConsentTerm(draft.id)).controllers).toEqual(preview.controllers);
});
