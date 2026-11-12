import { beforeEach, expect, it } from "vitest";
import { ageLabel } from "@/features/patients/shared";
import { guardianEffectLabel } from "@/features/patients/detail";
import { createPatientsMock } from "@/mocks/patients/data";
import { getPatientStore, patientId, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { getMockSession } from "@/mocks/session";
const api = () => createPatientsMock(getMockSession());
beforeEach(() => {
  resetPatientsStore();
  patientMockControls.latencyMs = 0;
});
it("idade de bebês em meses completos e dos demais em anos", () => {
  expect(ageLabel({ age: 0, birthDate: "2026-03-12" }, "2026-11-12")).toBe("8 meses");
  expect(ageLabel({ age: 0, birthDate: "2026-03-13" }, "2026-11-12")).toBe("7 meses");
  expect(ageLabel({ age: 0, birthDate: "2026-10-12" }, "2026-11-12")).toBe("1 mês");
  expect(ageLabel({ age: 12, birthDate: "2014-11-12" }, "2026-11-12")).toBe("12 anos");
});
it.each(["mother", "father", "tutor", "judicial_guardian"] as const)(
  "maioridade explica perda de efeito do vínculo %s",
  (relationship) => {
    const link = { relationship, isLegal: true, isFinancial: true, legalEffective: false };
    expect(guardianEffectLabel(link, false)).toBe("Maior de idade: vínculo só financeiro");
    expect(guardianEffectLabel({ ...link, isFinancial: false }, false)).toBe("Maior de idade");
  },
);
it("busca ignora letras soltas e recusa a a a sem consumir limite", async () => {
  await expect(api().search({ query: "a a a" })).rejects.toMatchObject({ code: "validation_failed" });
  expect(getPatientStore().usage).toEqual({});
  expect(await api().search({ query: "a Ana a" })).toEqual(await api().search({ query: "Ana" }));
});
it("PATCH só com versão e confirmação de duplicidades é recusado", async () => {
  await expect(
    api().update(patientId(1), { version: 1, acknowledgedDuplicateIds: [patientId(2)] }),
  ).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "", message: "Nenhuma alteração para salvar" }] },
  });
  expect(getPatientStore().people[0]!.version).toBe(1);
});
it("reativar duplicado exige rede e revoga canais sem alterar o cadastro correto", async () => {
  const id = patientId(20);
  await api().recordConsent(id, {
    purpose: "promotions",
    channels: ["sms"],
    givenBy: "self",
    method: "digital",
    termId: patientId(201),
  });
  const duplicate = await api().inactivate(id, { version: 1, reason: "duplicate", duplicateOfId: patientId(1) });
  const correct = await api().consents(patientId(1));
  await expect(
    createPatientsMock(getMockSession("recepcao")).reactivate(id, { version: duplicate.version }),
  ).rejects.toMatchObject({ code: "access.forbidden" });
  await api().reactivate(id, { version: duplicate.version });
  expect((await api().consents(id)).current.every((s) => !s.authorized)).toBe(true);
  expect(await api().consents(patientId(1))).toEqual(correct);
});
it("sem nascimento só revogação é aceita para titular", async () => {
  getPatientStore().people[0]!.birthDate = null;
  await expect(
    api().recordConsent(patientId(1), {
      purpose: "promotions",
      channels: ["sms"],
      givenBy: "self",
      method: "digital",
      termId: patientId(201),
    }),
  ).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [expect.objectContaining({ path: "givenBy" })] },
  });
  await expect(
    api().recordConsent(patientId(1), {
      purpose: "vaccination_reminders",
      channels: [],
      givenBy: "self",
      method: "digital",
    }),
  ).resolves.toMatchObject({ channels: [] });
});
it("CNPJ de outra unidade não serve para nova autorização, mas não impede retirada", async () => {
  const db = getPatientStore();
  db.terms.find((t) => t.id === patientId(200))!.controllers = [];
  await expect(
    api().recordConsent(patientId(1), {
      purpose: "vaccination_reminders",
      channels: ["sms"],
      givenBy: "self",
      method: "digital",
      termId: patientId(200),
    }),
  ).rejects.toMatchObject({
    code: "consent.term_invalid",
    problem: {
      errors: [expect.objectContaining({ path: "termId", message: expect.stringContaining("CNPJ desta unidade") })],
    },
  });
  await expect(
    api().recordConsent(patientId(1), {
      purpose: "vaccination_reminders",
      channels: ["whatsapp"],
      givenBy: "self",
      method: "digital",
      termId: patientId(200),
    }),
  ).resolves.toMatchObject({ channels: ["whatsapp"] });
});
