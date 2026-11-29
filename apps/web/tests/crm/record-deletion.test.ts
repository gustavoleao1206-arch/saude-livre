import { beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createCrmMock } from "@/mocks/crm/data";
import { commerceMockControls } from "@/mocks/commerce/store";
import { firstContact, reset } from "./fixtures";
beforeEach(reset);
it.each([0, 24 * 3600000])("autor anula em %s ms; registro volta à lista sem último contato", async (elapsed) => {
  const { api, input, item } = await firstContact("purchased", "will_come");
  const contact = await api.registerContact(input);
  expect(
    (await api.contactList({ unitId: input.unitId, list: input.list })).items.some(
      (r) => r.person.id === item.person.id,
    ),
  ).toBe(false);
  commerceMockControls.now = new Date(Date.parse(contact.created.at) + elapsed).toISOString();
  const voided = await api.voidContact(contact.id, { reason: "duplicate" });
  expect(voided.voided?.reason).toBe("duplicate");
  expect(await api.voidContact(contact.id, { reason: "wrong_person" })).toEqual(voided);
  const row = (await api.contactList({ unitId: input.unitId, list: input.list })).items.find(
    (r) => r.person.id === item.person.id,
  );
  expect(row?.lastContact).toBeNull();
  expect((await api.history({ unitId: input.unitId })).items[0]?.voided).toEqual(voided.voided);
});
it("fora de 24 h ou de outro autor exige crm.void na unidade", async () => {
  const { api, input, session } = await firstContact();
  const contact = await api.registerContact(input);
  const another = { ...session, user: { ...session.user, id: session.units[0]!.id } };
  await expect(createCrmMock(another).voidContact(contact.id, { reason: "wrong_outcome" })).rejects.toMatchObject({
    code: "crm.void_not_allowed",
  });
  commerceMockControls.now = new Date(
    Date.parse(contact.created.at) + C.CRM_CONTACT_VOID_WINDOW_HOURS * 3600000 + 1,
  ).toISOString();
  await expect(api.voidContact(contact.id, { reason: "wrong_outcome" })).rejects.toMatchObject({
    code: "crm.void_not_allowed",
  });
  const manager = { ...another, permissions: [...another.permissions, "crm.void" as const] };
  expect((await createCrmMock(manager).voidContact(contact.id, { reason: "wrong_outcome" })).voided?.userId).toBe(
    another.user.id,
  );
});
it("sem crm.contact ou fora da unidade responde não encontrado, mesmo com crm.void", async () => {
  const { api, input, session } = await firstContact();
  const contact = await api.registerContact(input);
  const denied = {
    ...session,
    permissions: session.permissions.filter((p) => p !== "crm.contact"),
    networkPermissions: ["crm.void" as const],
  };
  await expect(createCrmMock(denied).voidContact(contact.id, { reason: "duplicate" })).rejects.toMatchObject({
    code: "resource.not_found",
  });
  await expect(
    createCrmMock({ ...session, activeUnitId: session.units[1]!.id }).voidContact(contact.id, { reason: "duplicate" }),
  ).rejects.toMatchObject({ code: "resource.not_found" });
});
it("aceita só motivo fechado e anulação de opted_out não restaura autorização", async () => {
  const { api, input, item } = await firstContact("offers", "opted_out");
  const contact = await api.registerContact(input);
  await expect(api.voidContact(contact.id, { reason: "texto livre" as C.CrmContactVoidReason })).rejects.toMatchObject({
    code: "validation_failed",
  });
  await api.voidContact(contact.id, { reason: "wrong_person" });
  expect((await api.history({ unitId: input.unitId })).items[0]?.consentRevoked).toBe(true);
  expect(
    (await api.contactList({ unitId: input.unitId, list: input.list })).items.some(
      (r) => r.person.id === item.person.id,
    ),
  ).toBe(false);
});
