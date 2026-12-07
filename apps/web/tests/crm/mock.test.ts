import { beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createCrmMock } from "@/mocks/crm/data";
import { commerceMockControls } from "@/mocks/commerce/store";
import { getMockSession } from "@/mocks/session";
import { firstContact, reception, reset, unpublish } from "./fixtures";
beforeEach(reset);
it("valida contratos, pagina sem dados pessoais no cursor e filtra as linhas", async () => {
  const api = createCrmMock(reception());
  const query = { unitId: reception().activeUnitId!, list: "purchased" as const, limit: 1 };
  const first = C.CrmContactListPageSchema.parse(await api.contactList(query));
  const next = await api.contactList({ ...query, cursor: first.nextCursor! });
  expect(first.items[0]!.person.name).toBe("Ana Exemplo CRM");
  expect(next.items[0]!.contact.relation).toBe("guardian");
  expect(next.items[0]!.channels).toEqual(["whatsapp"]);
  expect(first.nextCursor).toBe(first.items[0]!.person.id);
  const filtered = await api.contactList({ ...query, group: "influenza" });
  expect(filtered.items).toHaveLength(1);
  expect(filtered.items[0]!.lines.map((line) => line.group)).toEqual(["influenza"]);
  expect(first.evaluatedOn).toBe("2026-11-27");
});
it("oportunidades valem pelo cadastro, com ou sem termo publicado (ADR-0043)", async () => {
  const { api, input } = await firstContact("offers");
  expect((await api.contactList(input)).items).toHaveLength(3);
  unpublish();
  expect((await api.contactList(input)).items).toHaveLength(3);
  await expect(api.registerContact(input)).resolves.toMatchObject({ outcome: input.outcome });
});
it("rejeita canal não autorizado, linhas alheias, seleção vazia e pessoa fora da lista", async () => {
  const { api, input } = await firstContact();
  await expect(api.registerContact({ ...input, channel: "sms" })).rejects.toMatchObject({
    code: "crm.channel_not_allowed",
  });
  await expect(api.registerContact({ ...input, groups: ["bcg"] })).rejects.toMatchObject({ code: "validation_failed" });
  await expect(api.registerContact({ ...input, groups: [] })).rejects.toMatchObject({ code: "validation_failed" });
  await expect(api.registerContact({ ...input, personId: crypto.randomUUID() })).rejects.toMatchObject({
    code: "crm.not_in_list",
  });
});
it.each(C.CRM_REACHED_OUTCOMES)("%s retira das duas listas por exatamente 30 dias", async (outcome) => {
  const { api, input } = await firstContact("purchased", outcome);
  await api.registerContact(input);
  commerceMockControls.now = "2026-12-27T12:59:59Z";
  for (const list of C.CRM_LISTS)
    expect((await api.contactList({ ...input, list })).items.some((item) => item.person.id === input.personId)).toBe(
      false,
    );
  await expect(api.registerContact(input)).rejects.toMatchObject({ code: "crm.not_in_list" });
  commerceMockControls.now = "2026-12-27T13:00:00Z";
  for (const list of C.CRM_LISTS)
    expect((await api.contactList({ ...input, list })).items.some((item) => item.person.id === input.personId)).toBe(
      true,
    );
});
it.each(["no_answer", "wrong_number"] as const)("%s mantém a pessoa e atualiza o último contato", async (outcome) => {
  const { api, input } = await firstContact("purchased", outcome);
  await api.registerContact(input);
  expect((await api.contactList(input)).items[0]!.lastContact?.outcome).toBe(outcome);
});
it("revoga só a finalidade escolhida e mantém histórico decrescente por pessoa", async () => {
  const { api, input } = await firstContact();
  const old = await api.registerContact(input);
  commerceMockControls.now = "2026-11-27T14:00:00Z";
  const revoked = await api.registerContact({ ...input, outcome: "opted_out" });
  expect(revoked.consentRevoked).toBe(true);
  expect((await api.contactList(input)).items.some((item) => item.person.id === input.personId)).toBe(false);
  expect(
    (await api.contactList({ ...input, list: "offers" })).items.some((item) => item.person.id === input.personId),
  ).toBe(true);
  expect((await api.history({ unitId: input.unitId, personId: input.personId })).items.map((item) => item.id)).toEqual([
    revoked.id,
    old.id,
  ]);
  expect((await api.history({ unitId: input.unitId, personId: crypto.randomUUID() })).items).toEqual([]);
});
it("isola unidades, tenants e permissões", async () => {
  const { api, input } = await firstContact();
  await expect(api.contactList({ ...input, unitId: reception().units[1]!.id })).rejects.toMatchObject({
    code: "validation_failed",
  });
  await expect(createCrmMock(getMockSession("auditor")).registerContact(input)).rejects.toMatchObject({
    code: "access.forbidden",
  });
  await expect(createCrmMock(getMockSession("aplicador")).history({ unitId: input.unitId })).rejects.toMatchObject({
    code: "access.forbidden",
  });
  const otherUnit = reception();
  otherUnit.activeUnitId = otherUnit.units[1]!.id;
  expect((await createCrmMock(otherUnit).contactList({ ...input, unitId: otherUnit.activeUnitId })).items).toEqual([]);
  await api.registerContact(input);
  const otherTenant = reception();
  otherTenant.tenant.id = crypto.randomUUID();
  expect((await createCrmMock(otherTenant).history({ unitId: input.unitId })).items).toEqual([]);
});
